export interface AuditErrorEvent {
  request_id: string;
  service: 'web';
  severity: 'error';
  event_name: string;
  message: string;
  error_code: string;
  details?: Record<string, unknown>;
  occurred_at: string;
}

/**
 * Adapter contract only. The QStash publisher that persists this event to
 * audit_log is deliberately outside this route task.
 */
export interface AuditLogPublisher {
  publish(serializedEvent: string): Promise<void>;
}

export interface LoggerEnvironment {
  AUDIT_LOG_PUBLISHER?: AuditLogPublisher;
}

export function logError(
  env: LoggerEnvironment,
  event: Omit<AuditErrorEvent, 'service' | 'severity' | 'occurred_at'>,
): void {
  const publisher = env.AUDIT_LOG_PUBLISHER;
  if (!publisher) return;

  const payload: AuditErrorEvent = {
    ...event,
    service: 'web',
    severity: 'error',
    occurred_at: new Date().toISOString(),
  };

  try {
    void publisher.publish(JSON.stringify(payload)).catch(() => undefined);
  } catch {
    // The audit adapter is fire-and-forget by contract and cannot break a response.
  }
}
