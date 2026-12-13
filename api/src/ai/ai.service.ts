import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth/auth-user';
import { ClockService } from '../common/clock.service';
import { addDays, toDay } from '../common/dates';
import { InventoryService } from '../inventory/inventory.service';
import { OrdersService } from '../orders/orders.service';
import { PlanningService } from '../planning/planning.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReceiptsService } from '../receipts/receipts.service';
import {
  ExceptionFacts,
  NoteContext,
  PROMPT_VERSION,
  Proposal,
  ValidatedAction,
} from './ai.types';
import { AnswerCache } from './answer-cache';
import { EARLIER_WORDS, LATER_WORDS } from './note-words';
import { AiProvider } from './providers/ai-provider';
import { ClaudeProvider } from './providers/claude.provider';
import { FallbackProvider } from './providers/fallback.provider';
import { HostedProvider } from './providers/hosted.provider';
import { LocalProvider } from './providers/local.provider';

const OPEN_ORDER = ['DRAFT', 'CONFIRMED'] as const;
const MAX_ACTIONS_PER_NOTE = 5;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * AI features (DESIGN.md §10): propose → validate → preview → a person applies → audit.
 * The AI never writes to the database. It only produces proposals; applying one calls the
 * same service method as the matching button, so every rule (versions, states, locks, replan)
 * still applies.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly fallback = new FallbackProvider();
  /**
   * AI_PROVIDER=hosted → Groq (or any OpenAI-compatible API); AI_PROVIDER=local → Ollama;
   * an Anthropic key → Claude; otherwise (or AI_PROVIDER=fallback) → rules.
   * The rules are also the backup for every model.
   */
  private readonly primary: AiProvider = pickProvider(this.fallback);
  private readonly answers = new AnswerCache();

  constructor(
    private readonly prisma: PrismaService,
    private readonly planning: PlanningService,
    private readonly receipts: ReceiptsService,
    private readonly orders: OrdersService,
    private readonly inventory: InventoryService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  /** Which reader is active, and for a local model whether it's ready (and if not, how to fix it). */
  async status() {
    const base = {
      provider: this.primary.name,
      model: this.primary.model ?? 'rules',
      promptVersion: PROMPT_VERSION.NOTE,
      today: this.clock.today(),
    };
    if (!this.primary.check)
      return { ...base, ready: true, problem: null, installed: [] };
    return { ...base, ...(await this.primary.check()) };
  }

  // Feature A: planner note → proposed actions
  async proposeFromNote(note: string, user: AuthUser) {
    const context = await this.noteContext();
    const started = Date.now();
    const { result, provider, error, cached } = await this.withFallback(
      (p) => p.readNote(note, context),
      AnswerCache.key(PROMPT_VERSION.NOTE, this.primary.model, note, context),
    );

    // Limit the blast radius: one note can't turn into a bulk change, whatever the model says.
    const tooMany = result.actions.length > MAX_ACTIONS_PER_NOTE;
    const actions: ValidatedAction[] = [];
    for (const [i, p] of result.actions.entries()) {
      const a = await this.validate(i + 1, p, !tooMany);
      actions.push(
        tooMany
          ? {
              ...a,
              valid: false,
              preview: [],
              problem: `One note may ask for at most ${MAX_ACTIONS_PER_NOTE} changes; this one asked for ${result.actions.length}. Bulk changes are not allowed.`,
            }
          : a,
      );
    }

    const output = {
      actions,
      unclear: result.unclear,
      latencyMs: Date.now() - started,
      cached,
    };
    const interaction = await this.prisma.aiInteraction.create({
      data: {
        feature: 'NOTE_TO_ACTIONS',
        userId: user.id,
        input: { note },
        promptVersion: PROMPT_VERSION.NOTE,
        provider,
        output: json(output),
        error,
      },
    });
    return { interactionId: interaction.id, provider, ...output };
  }

  // Feature B: exception summary with recommended actions
  async summarizeException(exceptionId: number, user: AuthUser) {
    const facts = await this.exceptionFacts(exceptionId);
    const started = Date.now();
    const { result, provider, error, cached } = await this.withFallback(
      (p) => p.summarize(facts.facts),
      AnswerCache.key(PROMPT_VERSION.SUMMARY, this.primary.model, facts.facts),
    );

    // The AI may only point at candidates our code built. Anything else is dropped.
    const recommended = result.recommended.filter((r) =>
      facts.actions.some((a) => a.id === r.candidateId && a.valid),
    );
    const output = {
      whatHappened: result.whatHappened,
      currentPlan: result.currentPlan,
      recommended,
      actions: facts.actions,
      latencyMs: Date.now() - started,
      cached,
    };
    const interaction = await this.prisma.aiInteraction.create({
      data: {
        feature: 'EXCEPTION_SUMMARY',
        userId: user.id,
        input: { exceptionId },
        promptVersion: PROMPT_VERSION.SUMMARY,
        provider,
        output: json(output),
        error,
      },
    });
    return { interactionId: interaction.id, provider, ...output };
  }

  // Apply / reject
  /**
   * Applies the ticked actions. Claiming the interaction (PROPOSED → APPLIED in one conditional
   * update) makes this idempotent: a double click applies once, the second gets 409.
   * Each action is re-validated against current data, then run through the normal service.
   */
  async apply(interactionId: number, actionIds: number[], user: AuthUser) {
    const interaction = await this.prisma.aiInteraction.findUnique({
      where: { id: interactionId },
    });
    if (!interaction)
      throw new NotFoundException(`AI interaction ${interactionId} not found`);
    const { count } = await this.prisma.aiInteraction.updateMany({
      where: { id: interactionId, status: 'PROPOSED' },
      data: { status: 'APPLIED' },
    });
    if (count === 0)
      throw new ConflictException(
        `These suggestions were already ${interaction.status.toLowerCase().replace('_', ' ')}`,
      );

    const stored =
      (interaction.output as { actions?: ValidatedAction[] } | null)?.actions ??
      [];
    const results: { id: number; ok: boolean; message: string }[] = [];
    for (const id of [...new Set(actionIds)]) {
      const original = stored.find((a) => a.id === id);
      if (!original) {
        results.push({ id, ok: false, message: 'No such suggestion' });
        continue;
      }
      try {
        const fresh = await this.validate(id, original.source, false);
        if (!fresh.valid) throw new Error(fresh.problem ?? 'No longer valid');
        await this.audit.withAiInteraction(interactionId, () =>
          this.execute(fresh, user, interactionId),
        );
        results.push({ id, ok: true, message: fresh.description });
      } catch (e) {
        results.push({
          id,
          ok: false,
          message: e instanceof Error ? e.message : String(e),
        });
      }
    }

    const ok = results.filter((r) => r.ok).length;
    const status =
      ok === 0
        ? 'PROPOSED'
        : ok === results.length
          ? 'APPLIED'
          : 'PARTIALLY_APPLIED';
    await this.prisma.aiInteraction.update({
      where: { id: interactionId },
      data: {
        status,
        output: json({ ...(interaction.output as object), results }),
      },
    });
    return { status, results };
  }

  async reject(interactionId: number) {
    const { count } = await this.prisma.aiInteraction.updateMany({
      where: { id: interactionId, status: 'PROPOSED' },
      data: { status: 'REJECTED' },
    });
    if (count === 0)
      throw new ConflictException('Only open suggestions can be rejected');
    return { status: 'REJECTED' };
  }

  list(limit = 30) {
    return this.prisma.aiInteraction.findMany({
      orderBy: { id: 'desc' },
      take: Math.min(limit, 100),
      include: { user: { select: { name: true } } },
    });
  }

  // validation: the AI's words → checked, resolved, previewed action
  private async validate(
    id: number,
    proposal: Proposal,
    withPreview = true,
  ): Promise<ValidatedAction> {
    const today = this.clock.today();
    // Models are unreliable at date arithmetic, so they return day counts and we add them here.
    let p = proposal;
    // For a receipt, "3 days late" (shiftDays) is more specific than a count from today,
    // so if a model fills both, the shift wins (it's applied once the receipt is loaded).
    const receiptShift =
      (p.type === 'DELAY_RECEIPT' || p.type === 'EXPEDITE_RECEIPT') &&
      p.shiftDays !== null;
    if (p.date === null && p.daysFromToday !== null && !receiptShift)
      p = { ...p, date: addDays(today, p.daysFromToday) };
    const v: ValidatedAction = {
      id,
      type: p.type,
      description: '',
      evidence: p.evidence,
      confidence: Math.max(0, Math.min(1, p.confidence)),
      valid: false,
      problem: null,
      target: {},
      skuIds: [],
      preview: [],
      source: p,
    };
    const fail = (problem: string, description: string) => ({
      ...v,
      description,
      problem,
    });

    if (
      p.date !== null &&
      (!DAY.test(p.date) || Number.isNaN(Date.parse(p.date)))
    ) {
      return fail(`"${p.date}" is not a valid date`, p.evidence);
    }

    if (p.type === 'DELAY_RECEIPT' || p.type === 'EXPEDITE_RECEIPT') {
      const verb = p.type === 'DELAY_RECEIPT' ? 'Delay' : 'Expedite';
      const r = p.receiptCode
        ? await this.prisma.receipt.findUnique({
            where: { receiptCode: p.receiptCode.toUpperCase() },
          })
        : null;
      if (r && p.date === null && p.shiftDays !== null) {
        p = { ...p, date: addDays(toDay(r.expectedArrivalDate), p.shiftDays) };
        v.source = p;
      }
      const description = `${verb} ${p.receiptCode ?? '?'} to ${p.date ?? '?'}`;
      if (!r)
        return fail(
          `Receipt ${p.receiptCode ?? '(none given)'} does not exist`,
          description,
        );
      if (r.status !== 'PLANNED' && r.status !== 'IN_TRANSIT')
        return fail(`${r.receiptCode} is already ${r.status}`, description);
      if (!p.date) return fail('No date given', description);
      const eta = toDay(r.expectedArrivalDate);
      if (p.type === 'DELAY_RECEIPT' && p.date <= eta)
        return fail(
          `${r.receiptCode} is already due ${eta}; ${p.date} is not later`,
          description,
        );
      if (p.type === 'EXPEDITE_RECEIPT' && p.date >= eta)
        return fail(
          `${r.receiptCode} is due ${eta}; ${p.date} is not earlier`,
          description,
        );
      if (p.type === 'EXPEDITE_RECEIPT' && p.date < today)
        return fail(`${p.date} is in the past`, description);
      // The note's own words decide the direction. A reader that turns "slipped" into an
      // expedite (or "expedite" into a delay) is wrong, however valid the date looks.
      const later = LATER_WORDS.exec(p.evidence)?.[0];
      const earlier = EARLIER_WORDS.exec(p.evidence)?.[0];
      if (p.type === 'EXPEDITE_RECEIPT' && later && !earlier)
        return fail(
          `The note says ${r.receiptCode} is later ("${later}"), but this would bring it earlier`,
          description,
        );
      if (p.type === 'DELAY_RECEIPT' && earlier && !later)
        return fail(
          `The note says ${r.receiptCode} comes earlier ("${earlier}"), but this would push it later`,
          description,
        );
      const ok = {
        ...v,
        valid: true,
        description: `${description} (now ${eta})`,
        target: { receiptId: r.id, date: p.date },
        skuIds: [r.skuId],
      };
      if (withPreview)
        ok.preview = await this.planning.simulate([r.skuId], (input) => {
          const rec = input.openReceipts.find((x) => x.receiptId === r.id);
          if (rec) rec.eta = p.date!;
        });
      return ok;
    }

    // The other three act on an order (and maybe one of its lines).
    const order = p.orderNumber
      ? await this.prisma.order.findUnique({
          where: { orderNumber: p.orderNumber.toUpperCase() },
          include: { lines: { include: { sku: true } } },
        })
      : null;
    const label = p.orderNumber ?? '?';
    if (!order)
      return fail(
        `Order ${p.orderNumber ?? '(none given)'} does not exist`,
        `${p.type} on ${label}`,
      );
    if (!(OPEN_ORDER as readonly string[]).includes(order.status)) {
      return fail(
        `${order.orderNumber} is ${order.status}; it can no longer change`,
        `${p.type} on ${label}`,
      );
    }

    if (p.type === 'CHANGE_PRIORITY') {
      const description = `Make ${order.orderNumber} ${p.priority ?? '?'} priority (now ${order.priority})`;
      if (!p.priority) return fail('No priority given', description);
      if (p.priority === order.priority)
        return fail(
          `${order.orderNumber} is already ${order.priority}`,
          description,
        );
      const skuIds = order.lines.map((l) => l.skuId);
      const ok = {
        ...v,
        valid: true,
        description,
        target: { orderId: order.id, priority: p.priority },
        skuIds,
      };
      if (withPreview)
        ok.preview = await this.planning.simulate(skuIds, (input) => {
          for (const l of input.lines)
            if (l.orderNumber === order.orderNumber) l.priority = p.priority!;
        });
      return ok;
    }

    // Line-level: pick the line by number, by SKU, or the only line.
    const line =
      (p.lineNo !== null
        ? order.lines.find((l) => l.lineNo === p.lineNo)
        : undefined) ??
      (p.skuCode
        ? order.lines.find((l) => l.sku.skuCode === p.skuCode!.toUpperCase())
        : undefined) ??
      (order.lines.length === 1 ? order.lines[0] : undefined);
    const where = line
      ? `${order.orderNumber} line ${line.lineNo} (${line.sku.skuCode})`
      : order.orderNumber;

    if (p.type === 'REASSIGN_LOCATION') {
      const loc = p.locationCode
        ? await this.prisma.location.findUnique({
            where: { code: p.locationCode.toUpperCase() },
          })
        : null;
      const description = `Ship ${where} from ${loc?.code ?? p.locationCode ?? '?'}`;
      if (!line)
        return fail(
          `${order.orderNumber} has ${order.lines.length} lines; say which one`,
          description,
        );
      if (!loc)
        return fail(
          `Location ${p.locationCode ?? '(none given)'} does not exist`,
          description,
        );
      if (line.preferredLocationId === loc.id)
        return fail(`Already set to ship only from ${loc.code}`, description);
      const ok = {
        ...v,
        valid: true,
        description,
        target: { lineId: line.id, locationId: loc.id },
        skuIds: [line.skuId],
      };
      if (withPreview)
        ok.preview = await this.planning.simulate([line.skuId], (input) => {
          const d = input.lines.find((x) => x.lineId === line.id);
          if (d) d.preferredLocationId = loc.id;
        });
      return ok;
    }

    // OVERRIDE_PROMISE: no replan needed, the override sits next to the computed date.
    const description = `Promise ${where} for ${p.date ?? '?'}`;
    if (!line)
      return fail(
        `${order.orderNumber} has ${order.lines.length} lines; say which one`,
        description,
      );
    if (!p.date) return fail('No date given', description);
    if (p.date < today) return fail(`${p.date} is in the past`, description);
    const current = line.promisedDateOverride ?? line.promisedDate;
    return {
      ...v,
      valid: true,
      description,
      target: { lineId: line.id, date: p.date },
      skuIds: [line.skuId],
      preview: [
        {
          orderNumber: order.orderNumber,
          lineNo: line.lineNo,
          before: {
            promised: current ? toDay(current) : null,
            backordered: line.backorderedQty,
          },
          after: { promised: p.date, backordered: line.backorderedQty },
        },
      ],
    };
  }

  /** Runs one checked action through the same service the UI button uses. */
  private async execute(
    a: ValidatedAction,
    user: AuthUser,
    interactionId: number,
  ) {
    const reason = `AI suggestion #${interactionId}: "${a.evidence}"`.slice(
      0,
      500,
    );
    const t = a.target;
    switch (a.type) {
      case 'DELAY_RECEIPT':
      case 'EXPEDITE_RECEIPT': {
        const r = await this.prisma.receipt.findUniqueOrThrow({
          where: { id: t.receiptId },
        });
        const dto = {
          version: r.version,
          expectedArrivalDate: t.date!,
          reason,
        };
        return a.type === 'DELAY_RECEIPT'
          ? this.receipts.update(r.id, dto, user)
          : this.receipts.expedite(r.id, dto, user);
      }
      case 'REASSIGN_LOCATION':
        return this.orders.reassignLocation(
          t.lineId!,
          { locationId: t.locationId!, reason },
          user,
        );
      case 'OVERRIDE_PROMISE':
        return this.orders.overridePromise(
          t.lineId!,
          { date: t.date!, reason },
          user,
        );
      case 'CHANGE_PRIORITY': {
        const o = await this.prisma.order.findUniqueOrThrow({
          where: { id: t.orderId },
        });
        return this.orders.update(
          o.id,
          { version: o.version, priority: t.priority },
          user,
        );
      }
    }
  }

  // context and facts
  /**
   * The model first; if it fails or none is configured, the rules fallback. The error is kept for
   * the log. A model answer for exactly the same input is reused instead of calling again.
   */
  private async withFallback<T>(
    call: (p: AiProvider) => Promise<T>,
    cacheKey: string,
  ) {
    if (this.primary !== this.fallback) {
      const hit = this.answers.get<T>(cacheKey);
      if (hit !== undefined)
        return {
          result: hit,
          provider: this.primary.name,
          error: null as string | null,
          cached: true,
        };
      try {
        const result = await call(this.primary);
        this.answers.set(cacheKey, result);
        return {
          result,
          provider: this.primary.name,
          error: null as string | null,
          cached: false,
        };
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        this.logger.warn(
          `${this.primary.name} failed, using rules fallback: ${error}`,
        );
        return {
          result: await call(this.fallback),
          provider: this.fallback.name,
          error,
          cached: false,
        };
      }
    }
    return {
      result: await call(this.fallback),
      provider: this.fallback.name,
      error: null as string | null,
      cached: false,
    };
  }

  private async noteContext(): Promise<NoteContext> {
    const [locations, receipts, orders] = await Promise.all([
      this.prisma.location.findMany({ orderBy: { code: 'asc' } }),
      this.prisma.receipt.findMany({
        where: { status: { in: ['PLANNED', 'IN_TRANSIT'] } },
        include: { sku: true, location: true },
      }),
      this.prisma.order.findMany({
        where: { status: { in: [...OPEN_ORDER] } },
        include: { lines: { include: { sku: true } } },
      }),
    ]);
    return {
      today: this.clock.today(),
      locations: locations.map((l) => ({ code: l.code, name: l.name })),
      receipts: receipts.map((r) => ({
        receiptCode: r.receiptCode,
        skuCode: r.sku.skuCode,
        locationCode: r.location.code,
        qty: r.qty,
        eta: toDay(r.expectedArrivalDate),
        status: r.status,
      })),
      orders: orders.map((o) => ({
        orderNumber: o.orderNumber,
        customerName: o.customerName,
        priority: o.priority,
        status: o.status,
        lines: o.lines.map((l) => ({
          lineNo: l.lineNo,
          skuCode: l.sku.skuCode,
          skuName: l.sku.name,
          qty: l.qty,
        })),
      })),
    };
  }

  /**
   * Facts and candidate actions for one exception, all computed by our code.
   * Candidates: other locations with enough free stock, expediting the receipt the line waits on,
   * raising priority, recording an agreed date. Each is validated and previewed like any proposal.
   */
  private async exceptionFacts(exceptionId: number) {
    const ex = await this.prisma.planException.findUnique({
      where: { id: exceptionId },
      include: {
        orderLine: {
          include: {
            order: true,
            sku: true,
            plannedLocation: true,
            allocations: { include: { receipt: true, location: true } },
          },
        },
      },
    });
    if (!ex) throw new NotFoundException(`Exception ${exceptionId} not found`);
    const line = ex.orderLine;
    const order = line.order;
    const today = this.clock.today();
    const stock = await this.inventory.overview(line.skuId);
    const receipts = await this.prisma.receipt.findMany({
      where: { skuId: line.skuId, status: { in: ['PLANNED', 'IN_TRANSIT'] } },
      include: { location: true },
      orderBy: { expectedArrivalDate: 'asc' },
    });

    const proposals: Proposal[] = [];
    const base: Omit<Proposal, 'type'> = {
      receiptCode: null,
      orderNumber: order.orderNumber,
      lineNo: line.lineNo,
      skuCode: line.sku.skuCode,
      locationCode: null,
      date: null,
      daysFromToday: null,
      shiftDays: null,
      priority: null,
      confidence: 1,
      evidence: 'suggested by the planning system',
    };
    const open = order.status === 'CONFIRMED' || order.status === 'DRAFT';
    if (open) {
      for (const row of stock) {
        if (
          row.location.id !== line.plannedLocationId &&
          row.atpNow >= line.qty
        ) {
          proposals.push({
            ...base,
            type: 'REASSIGN_LOCATION',
            locationCode: row.location.code,
          });
        }
      }
      const target =
        order.requestedShipDate && toDay(order.requestedShipDate) > today
          ? toDay(order.requestedShipDate)
          : today;
      const waitingOn = new Set(
        line.allocations.filter((a) => a.receiptId).map((a) => a.receiptId),
      );
      for (const r of receipts) {
        const eta = toDay(r.expectedArrivalDate);
        const relevant =
          waitingOn.has(r.id) ||
          r.locationId === (line.preferredLocationId ?? line.plannedLocationId);
        if (relevant && eta > target) {
          proposals.push({
            ...base,
            type: 'EXPEDITE_RECEIPT',
            orderNumber: null,
            lineNo: null,
            skuCode: null,
            receiptCode: r.receiptCode,
            date: target,
          });
        }
      }
      if (
        order.priority !== 'HIGH' &&
        (line.backorderedQty > 0 ||
          ex.type === 'LATE_PROMISE' ||
          ex.type === 'PROMISE_SLIPPED')
      ) {
        proposals.push({
          ...base,
          type: 'CHANGE_PRIORITY',
          lineNo: null,
          skuCode: null,
          priority: 'HIGH',
        });
      }
      if (
        line.promisedDate &&
        ex.type === 'LATE_PROMISE' &&
        !line.promisedDateOverride
      ) {
        proposals.push({
          ...base,
          type: 'OVERRIDE_PROMISE',
          date: toDay(line.promisedDate),
          evidence: 'record the new date once the customer agrees',
        });
      }
    }
    const actions: ValidatedAction[] = [];
    for (const [i, p] of proposals.entries())
      actions.push(await this.validate(i + 1, p));

    const facts: ExceptionFacts = {
      today,
      exception: {
        type: ex.type,
        status: ex.status,
        message: (ex.details as { message?: string })?.message ?? ex.type,
        openedAt: ex.openedAt.toISOString(),
      },
      order: {
        orderNumber: order.orderNumber,
        customerName: order.customerName,
        priority: order.priority,
        status: order.status,
        requestedShipDate: order.requestedShipDate
          ? toDay(order.requestedShipDate)
          : null,
      },
      line: {
        lineNo: line.lineNo,
        skuCode: line.sku.skuCode,
        skuName: line.sku.name,
        qty: line.qty,
        plannedLocation: line.plannedLocation?.code ?? null,
        promisedDate: line.promisedDate ? toDay(line.promisedDate) : null,
        backordered: line.backorderedQty,
        reason: line.promiseReason,
        reservedFrom: line.allocations.map((a) =>
          a.receipt
            ? `${a.qty} from inbound ${a.receipt.receiptCode} (${toDay(a.receipt.expectedArrivalDate)})`
            : `${a.qty} on the shelf at ${a.location.code}`,
        ),
      },
      stockByLocation: stock.map((s) => ({
        location: s.location.code,
        onHand: s.onHand,
        freeNow: s.atpNow,
        inbound: s.inbound,
      })),
      openReceipts: receipts.map((r) => ({
        receiptCode: r.receiptCode,
        location: r.location.code,
        qty: r.qty,
        eta: toDay(r.expectedArrivalDate),
        delayedFrom:
          r.expectedArrivalDate > r.originalArrivalDate
            ? toDay(r.originalArrivalDate)
            : null,
      })),
      candidates: actions.map((a) => ({
        id: a.id,
        description: a.description,
        valid: a.valid,
        problem: a.problem,
        preview: a.preview,
      })),
    };
    return { facts, actions };
  }
}

function json(v: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
}

function pickProvider(fallback: FallbackProvider): AiProvider {
  const choice = process.env.AI_PROVIDER;
  if (choice === 'fallback') return fallback;
  if (choice === 'local') return new LocalProvider();
  if (choice === 'hosted') return new HostedProvider();
  if (process.env.ANTHROPIC_API_KEY) return new ClaudeProvider();
  return fallback;
}
