import type { Response } from 'express';
import type { SseEventType, SsePayload } from '../../../shared/types.js';

class SseBus {
  private clients = new Set<Response>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.heartbeatTimer = setInterval(() => {
      for (const res of this.clients) {
        try {
          res.write(': heartbeat\n\n');
        } catch {
          this.clients.delete(res);
        }
      }
    }, 25000);
    this.heartbeatTimer.unref();
  }

  addClient(res: Response): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    this.clients.add(res);
    this.sendToClient(res, {
      type: 'connected',
      timestamp: new Date().toISOString(),
      data: { message: 'מחובר לערוץ העדכונים החי' },
    });

    res.on('close', () => {
      this.clients.delete(res);
    });
  }

  emit(type: SseEventType, data: Record<string, unknown>): void {
    const payload: SsePayload = {
      type,
      timestamp: new Date().toISOString(),
      data,
    };
    for (const res of this.clients) {
      this.sendToClient(res, payload);
    }
  }

  private sendToClient(res: Response, payload: SsePayload): void {
    try {
      res.write(`event: ${payload.type}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
      this.clients.delete(res);
    }
  }
}

export const sseBus = new SseBus();
