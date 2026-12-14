import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import type { RootState } from '../app/store';
import type {
  AiApplyResult,
  AiProviderName,
  AiInteraction,
  AiProposal,
  AiSummary,
  ExceptionRow,
  ExceptionType,
  InventoryRow,
  LineInput,
  Location,
  LocationOption,
  OrderDetail,
  OrderFilters,
  OrderSummary,
  Page,
  Priority,
  Receipt,
  Sku,
  TimelineEvent,
  User,
} from './types';

// VITE_API_URL is baked in at build time (set it in Vercel's project settings).
const baseUrl = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';

/**
 * Any change can trigger a replan of a SKU, which can move promises, stock and exceptions
 * on other orders too. So every write marks all planning data as stale, and every visible
 * list refetches.
 */
const PLAN = ['Order', 'Inventory', 'Receipt', 'Exception'] as const;

// RTK Query owns all server data: fetching, caching, loading/error flags, refetching.
export const api = createApi({
  reducerPath: 'api',
  baseQuery: fetchBaseQuery({
    baseUrl,
    // The auth stub: every request says who is acting (read from the session slice).
    prepareHeaders: (headers, { getState }) => {
      const userId = (getState() as RootState).session.userId;
      if (userId) headers.set('X-User-Id', String(userId));
      return headers;
    },
  }),
  tagTypes: [...PLAN, 'Ai', 'Catalog'],
  endpoints: (build) => ({
    // reference data
    getUsers: build.query<User[], void>({ query: () => '/users' }),
    getSkus: build.query<Sku[], void>({ query: () => '/skus', providesTags: ['Catalog'] }),
    getLocations: build.query<Location[], void>({ query: () => '/locations', providesTags: ['Catalog'] }),
    // Codes can't change; names show up on every planning screen, so those refetch too.
    createSku: build.mutation<Sku, { skuCode: string; name: string; uom?: string; leadTimeDays?: number }>({
      query: (body) => ({ url: '/skus', method: 'POST', body }),
      invalidatesTags: ['Catalog'],
    }),
    updateSku: build.mutation<Sku, { id: number; name?: string; uom?: string; leadTimeDays?: number | null }>({
      query: ({ id, ...body }) => ({ url: `/skus/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Catalog', ...PLAN],
    }),
    createLocation: build.mutation<Location, { code: string; name: string }>({
      query: (body) => ({ url: '/locations', method: 'POST', body }),
      invalidatesTags: ['Catalog'],
    }),
    updateLocation: build.mutation<Location, { id: number; name: string }>({
      query: ({ id, ...body }) => ({ url: `/locations/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Catalog', ...PLAN],
    }),

    // orders
    getOrders: build.query<Page<OrderSummary>, OrderFilters>({
      query: (f) => ({
        url: '/orders',
        // Empty filters are left out of the URL.
        params: Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '' && v !== null)),
      }),
      providesTags: ['Order'],
    }),
    getOrder: build.query<OrderDetail, number>({
      query: (id) => `/orders/${id}`,
      providesTags: ['Order'],
    }),
    createOrder: build.mutation<
      { id: number },
      { orderNumber: string; customerName: string; priority: Priority; requestedShipDate?: string; confirm: boolean; lines: LineInput[] }
    >({
      query: (body) => ({ url: '/orders', method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),
    updateOrder: build.mutation<
      unknown,
      { id: number; version: number; customerName?: string; priority?: Priority; requestedShipDate?: string | null; lines?: LineInput[] }
    >({
      query: ({ id, ...body }) => ({ url: `/orders/${id}`, method: 'PATCH', body }),
      invalidatesTags: [...PLAN],
    }),
    // confirm / start-fulfillment / ship all take just the version.
    orderTransition: build.mutation<unknown, { id: number; version: number; action: 'confirm' | 'start-fulfillment' | 'ship' }>({
      query: ({ id, version, action }) => ({ url: `/orders/${id}/${action}`, method: 'POST', body: { version } }),
      invalidatesTags: [...PLAN],
    }),
    cancelOrder: build.mutation<unknown, { id: number; version: number; reasonCode: string; note: string }>({
      query: ({ id, ...body }) => ({ url: `/orders/${id}/cancel`, method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),
    splitOrder: build.mutation<
      { followUp: { id: number; orderNumber: string } },
      { id: number; version: number; shipNow: { lineId: number; qty: number }[]; reason: string }
    >({
      query: ({ id, ...body }) => ({ url: `/orders/${id}/split-shipment`, method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),
    // A RESTOCK return adds stock and replans, so it refreshes everything a receipt would.
    createReturn: build.mutation<
      { returnCode: string },
      { id: number; version: number; lineId: number; qty: number; condition: string; reason: string; note: string }
    >({
      query: ({ id, ...body }) => ({ url: `/orders/${id}/returns`, method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),
    reassignLocation: build.mutation<unknown, { lineId: number; locationId: number; reason: string }>({
      query: ({ lineId, ...body }) => ({ url: `/order-lines/${lineId}/reassign-location`, method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),
    overridePromise: build.mutation<unknown, { lineId: number; date: string | null; reason: string }>({
      query: ({ lineId, ...body }) => ({ url: `/order-lines/${lineId}/override-promise`, method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),

    // supply
    getInventory: build.query<InventoryRow[], { skuId?: number } | void>({
      query: (arg) => ({ url: '/inventory', params: arg && arg.skuId ? { skuId: arg.skuId } : undefined }),
      providesTags: ['Inventory'],
    }),
    getLocationOptions: build.query<LocationOption[], number>({
      query: (lineId) => `/order-lines/${lineId}/location-options`,
      providesTags: ['Order', 'Inventory', 'Receipt'],
    }),
    getTimeline: build.query<TimelineEvent[], number>({
      query: (skuId) => `/skus/${skuId}/timeline`,
      providesTags: ['Inventory', 'Order', 'Receipt'],
    }),
    adjustInventory: build.mutation<unknown, { skuId: number; locationId: number; delta: number; reason: string; version: number }>({
      query: (body) => ({ url: '/inventory/adjustments', method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),
    getReceipts: build.query<Receipt[], { status?: string } | void>({
      query: (arg) => ({ url: '/receipts', params: arg && arg.status ? { status: arg.status } : undefined }),
      providesTags: ['Receipt'],
    }),
    createReceipt: build.mutation<unknown, { receiptCode: string; skuId: number; locationId: number; qty: number; expectedArrivalDate: string }>({
      query: (body) => ({ url: '/receipts', method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),
    updateReceipt: build.mutation<unknown, { id: number; version: number; qty?: number; expectedArrivalDate?: string; reason: string }>({
      query: ({ id, ...body }) => ({ url: `/receipts/${id}`, method: 'PATCH', body }),
      invalidatesTags: [...PLAN],
    }),
    expediteReceipt: build.mutation<unknown, { id: number; version: number; expectedArrivalDate: string; reason: string }>({
      query: ({ id, ...body }) => ({ url: `/receipts/${id}/expedite`, method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),
    receiveReceipt: build.mutation<{ alreadyReceived: boolean }, number>({
      query: (id) => ({ url: `/receipts/${id}/receive`, method: 'POST' }),
      invalidatesTags: [...PLAN],
    }),
    cancelReceipt: build.mutation<unknown, { id: number; reason: string }>({
      query: ({ id, ...body }) => ({ url: `/receipts/${id}/cancel`, method: 'POST', body }),
      invalidatesTags: [...PLAN],
    }),

    // exceptions
    getExceptions: build.query<ExceptionRow[], { type?: string; status?: string; priority?: string; q?: string }>({
      query: (f) => ({ url: '/exceptions', params: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }),
      providesTags: ['Exception'],
    }),
    getExceptionSummary: build.query<{ type: ExceptionType; status: string; count: number }[], void>({
      query: () => '/exceptions/summary',
      providesTags: ['Exception'],
    }),
    acknowledgeException: build.mutation<unknown, { id: number; note: string }>({
      query: ({ id, note }) => ({ url: `/exceptions/${id}/acknowledge`, method: 'POST', body: { note } }),
      invalidatesTags: ['Exception', 'Order'],
    }),

    // AI: proposals change nothing, so they invalidate nothing. Only "apply" does.
    getAiStatus: build.query<
      { provider: AiProviderName; model: string; ready: boolean; problem: string | null; installed: string[] },
      void
    >({
      query: () => '/ai/status',
    }),
    proposeFromNote: build.mutation<AiProposal, string>({
      query: (note) => ({ url: '/ai/note-actions', method: 'POST', body: { note } }),
      invalidatesTags: ['Ai'],
    }),
    summarizeException: build.mutation<AiSummary, number>({
      query: (id) => ({ url: `/ai/exceptions/${id}/summary`, method: 'POST' }),
      invalidatesTags: ['Ai'],
    }),
    applyAi: build.mutation<AiApplyResult, { interactionId: number; actionIds: number[] }>({
      query: ({ interactionId, actionIds }) => ({
        url: `/ai/interactions/${interactionId}/apply`,
        method: 'POST',
        body: { actionIds },
      }),
      invalidatesTags: [...PLAN, 'Ai'],
    }),
    rejectAi: build.mutation<unknown, number>({
      query: (id) => ({ url: `/ai/interactions/${id}/reject`, method: 'POST' }),
      invalidatesTags: ['Ai'],
    }),
    getAiInteractions: build.query<AiInteraction[], void>({
      query: () => '/ai/interactions',
      providesTags: ['Ai'],
    }),

    // admin
    getPlanCheck: build.query<{ ok: boolean; mismatches: string[] }, void>({
      query: () => '/admin/plan-check',
      providesTags: [...PLAN],
    }),
    replanAll: build.mutation<unknown, void>({
      query: () => ({ url: '/admin/replan', method: 'POST' }),
      invalidatesTags: [...PLAN],
    }),
  }),
});

export const {
  useGetUsersQuery,
  useGetSkusQuery,
  useGetLocationsQuery,
  useGetLocationOptionsQuery,
  useCreateSkuMutation,
  useUpdateSkuMutation,
  useCreateLocationMutation,
  useUpdateLocationMutation,
  useGetOrdersQuery,
  useGetOrderQuery,
  useCreateOrderMutation,
  useUpdateOrderMutation,
  useOrderTransitionMutation,
  useCancelOrderMutation,
  useSplitOrderMutation,
  useCreateReturnMutation,
  useReassignLocationMutation,
  useOverridePromiseMutation,
  useGetInventoryQuery,
  useGetTimelineQuery,
  useAdjustInventoryMutation,
  useGetReceiptsQuery,
  useCreateReceiptMutation,
  useUpdateReceiptMutation,
  useExpediteReceiptMutation,
  useReceiveReceiptMutation,
  useCancelReceiptMutation,
  useGetExceptionsQuery,
  useGetExceptionSummaryQuery,
  useAcknowledgeExceptionMutation,
  useGetPlanCheckQuery,
  useReplanAllMutation,
  useGetAiStatusQuery,
  useProposeFromNoteMutation,
  useSummarizeExceptionMutation,
  useApplyAiMutation,
  useRejectAiMutation,
  useGetAiInteractionsQuery,
} = api;

/** Turn an RTK Query error into a sentence for the user (Nest sends { message: string | string[] }). */
export function errorMessage(err: unknown): string {
  const e = err as { status?: number | string; data?: { message?: string | string[] } };
  const m = e?.data?.message;
  if (Array.isArray(m)) return m.join('; ');
  if (typeof m === 'string') return m;
  if (e?.status === 'FETCH_ERROR') return 'Cannot reach the server. Is the API running?';
  return 'Something went wrong';
}
