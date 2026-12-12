import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Response } from 'express';

/**
 * Turns known database errors into clean HTTP errors instead of a 500:
 *  P2002 unique constraint (e.g. duplicate order_number) → 409
 *  P2025 record not found                                → 404
 *  P2003 foreign key (e.g. unknown skuId)                → 400
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  catch(err: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const map: Record<string, [number, string]> = {
      P2002: [HttpStatus.CONFLICT, 'Already exists'],
      P2025: [HttpStatus.NOT_FOUND, 'Not found'],
      P2003: [HttpStatus.BAD_REQUEST, 'Refers to a record that does not exist'],
    };
    const [status, error] = map[err.code] ?? [
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Database error',
    ];
    const target = (err.meta?.target as string[] | string | undefined) ?? '';
    res.status(status).json({
      statusCode: status,
      error,
      message: target ? `${error}: ${String(target)}` : error,
    });
  }
}
