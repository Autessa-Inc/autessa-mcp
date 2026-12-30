import { appendFileSync } from 'node:fs';
import type { FirewallCantVerify, FirewallChallenge, InspectResponse } from '@autessa/firewall';

/** One verdict as the proxy reports it through `onVerdict`. */
export interface VerdictEvent {
  phase: string;
  /** The upstream server's name. */
  server?: string;
  toolName?: string;
  verdict?: InspectResponse;
  /** Tools withheld from the client (TOOL_DEFINITIONS). */
  withheld?: string[];
  /** TOOL_CALL arguments or TOOL_RESULT content. Verdict logs leave it out unless `includePayloads` is set. */
  payload?: unknown;
  error?: unknown;
}

/** A call or a result that waits for the person to verify, or can't. It never has their answer. */
export interface VerificationEvent {
  phase: 'TOOL_CALL' | 'TOOL_RESULT';
  /** The upstream server's name. */
  server?: string;
  sessionId: string;
  toolName: string;
  /** What to ask them. Send their answer with `firewall.handleChallenge(challenge.challengeId, answer)`. */
  challenge?: Partial<FirewallChallenge> & { challengeId: string };
  /** They have to verify and can't: why (`code`), with a sentence for your logs. */
  cantVerify?: FirewallCantVerify;
  /** When a lockout ends (an ISO time). */
  until?: string;
}

export interface VerdictLogOptions {
  /** `stderr` (default) or a file path to append JSON lines to. Never stdout: that is the MCP channel on stdio. */
  destination?: 'stderr' | string;
  /** Also log tool arguments and results. Off by default: they can hold personal data. */
  includePayloads?: boolean;
  /** For tests: where lines go instead of the destination. */
  write?: (line: string) => void;
}

/**
 * A verdict logger for `onVerdict`: one JSON line per check with the time, phase, server, tool, action,
 * enforced, reasons, finding kinds, withheld tools, event id, and the challenge id when the person has to verify. Arguments and results are left out unless
 * `includePayloads` is set.
 */
export function createVerdictLogger(options: VerdictLogOptions = {}): (event: VerdictEvent) => void {
  const dest = options.destination ?? 'stderr';
  const write =
    options.write ??
    (dest === 'stderr' ? (line: string) => void process.stderr.write(line) : (line: string) => appendFileSync(dest, line, 'utf8'));
  return (event) => {
    const v = event.verdict;
    const kinds = [...new Set((v?.findings ?? []).map((f) => f.kind ?? f.code).filter((x): x is string => !!x))];
    const entry: Record<string, unknown> = {
      ts: new Date().toISOString(),
      phase: event.phase,
      ...(event.server ? { server: event.server } : {}),
      ...(event.toolName ? { toolName: event.toolName } : {}),
      ...(v
        ? {
            action: v.action ?? null,
            enforced: v.enforced !== false,
            reasons: v.reasons ?? [],
            ...(kinds.length ? { findings: kinds } : {}),
            ...(v.eventId ? { eventId: v.eventId } : {}),
            ...(v.challenge?.challengeId ? { challengeId: v.challenge.challengeId } : {}),
            ...(v.cantVerify?.code ? { cantVerify: v.cantVerify.code } : {}),
          }
        : {}),
      ...(event.withheld?.length ? { withheld: event.withheld } : {}),
      ...(event.error !== undefined ? { error: errorSummary(event.error) } : {}),
      ...(options.includePayloads && event.payload !== undefined ? { payload: event.payload } : {}),
    };
    try {
      write(JSON.stringify(entry) + '\n');
    } catch {
      // Logging never breaks the proxy.
    }
  };
}

function errorSummary(err: unknown): string {
  const e = err as { code?: unknown; status?: unknown; name?: unknown };
  const parts = [e?.name, e?.status, e?.code].filter((x) => x !== undefined && x !== null && x !== '').map(String);
  return parts.length ? parts.join(' ') : 'error';
}
