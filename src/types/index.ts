/**
 * Interface representing a bot client that can be started.
 */
export interface Bot {
  readonly name?: string;
  enabled: boolean;
  start(): Promise<void>;
  stop?(): Promise<void>;
}
