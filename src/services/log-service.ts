/** Log severity level. */
export type LogLevel = "debug" | "info" | "warn" | "error";

/** Shape of a single in-memory log record. */
export interface LogEntry {
    id: string;
    timestamp: number;
    level: LogLevel;
    message: string;
    context?: string;
    error?: unknown;
}

/**
 * In-memory ring-buffer logger (max 1 000 entries). `error` additionally
 * goes to the console; the buffer itself is diagnostic-only (no viewer).
 */
export class LogService {
    private _logs: LogEntry[] = [];
    private readonly MAX_LOGS = 1000;

    public debug(message: string, context?: string, details?: unknown) {
        this.addEntry("debug", message, context, details);
    }

    public info(message: string, context?: string, details?: unknown) {
        this.addEntry("info", message, context, details);
    }

    public warn(message: string, context?: string, details?: unknown) {
        this.addEntry("warn", message, context, details);
    }

    public error(message: string, context?: string, error?: unknown) {
        console.error(this.getPrefix(context), message, ...(error ? [error] : []));
        this.addEntry("error", message, context, error);
    }

    private getPrefix(context?: string) {
        return `[zotero-reader${context ? `:${context}` : ""}]`;
    }

    private addEntry(
        level: LogLevel,
        message: string,
        context?: string,
        error?: unknown,
    ) {
        const entry: LogEntry = {
            id: crypto.randomUUID(),
            timestamp: Date.now(),
            level,
            message,
            context,
            error,
        };

        this._logs.unshift(entry);
        if (this._logs.length > this.MAX_LOGS) {
            this._logs.pop();
        }
    }
}
