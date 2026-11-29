import type { Mode, TerminalHost } from "@melonsmasher/noli-presentation/terminal";

import { TerminalController } from "./controller";
import type { TerminalSurface } from "./surface";

/**
 * The app's terminal tabs and their lifetime. A thread owns its tabs
 * while the user moves between its Conversation, Changes and Agents: the
 * terminal screen unmounting releases nothing. A tab's PTY is released by
 * closing the tab, by opening the terminal of another thread (one thread's
 * terminals live at a time on a phone), or when its thread is archived or
 * deleted (`releaseThread`). There is no background keepalive: a suspended
 * app's stream drops, the server's 120 s lease then runs, and the tab shows
 * the outcome when the app returns.
 */

export interface TerminalTab {
  readonly id: number;
  readonly controller: TerminalController;
}

export interface ThreadTerminals {
  readonly machineId: string;
  readonly threadId: string;
  readonly tabs: readonly TerminalTab[];
  readonly active: number | null;
}

export interface OpenOptions {
  readonly host: TerminalHost;
  readonly cols: number;
  readonly rows: number;
  readonly mode: Mode;
  readonly shellIntegration: boolean;
  readonly surface: (cols: number, rows: number) => TerminalSurface;
}

export class TerminalStore {
  private current: ThreadTerminals | null = null;
  private nextTab = 1;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private changed(next: ThreadTerminals | null) {
    this.current = next;
    for (const listener of this.listeners) listener();
  }

  /** The thread whose terminals are live, if any. */
  get live(): ThreadTerminals | null {
    return this.current;
  }

  /** The tabs of a thread, or `null` when its terminals are not the live ones. */
  thread(machineId: string, threadId: string): ThreadTerminals | null {
    const current = this.current;
    return current && current.machineId === machineId && current.threadId === threadId
      ? current
      : null;
  }

  /** Opens a tab with a new shell; another thread's terminals are released first. */
  open(machineId: string, threadId: string, options: OpenOptions): TerminalTab {
    if (
      this.current &&
      (this.current.machineId !== machineId || this.current.threadId !== threadId)
    ) {
      this.releaseAll();
    }
    const controller = new TerminalController({
      machineId,
      threadId,
      host: options.host,
      surface: options.surface(options.cols, options.rows),
      cols: options.cols,
      rows: options.rows,
      mode: options.mode,
      shellIntegration: options.shellIntegration,
    });
    const tab: TerminalTab = { id: this.nextTab++, controller };
    const tabs = [...(this.current?.tabs ?? []), tab];
    this.changed({ machineId, threadId, tabs, active: tab.id });
    // The shell starts at the view's grid, once its view has measured it.
    controller.startWhenMeasured();
    return tab;
  }

  select(machineId: string, threadId: string, id: number): void {
    const current = this.thread(machineId, threadId);
    if (!current || !current.tabs.some((tab) => tab.id === id)) return;
    this.changed({ ...current, active: id });
  }

  /** Explicit close: the tab's PTY is released and its renderer freed. */
  close(machineId: string, threadId: string, id: number): void {
    const current = this.thread(machineId, threadId);
    const tab = current?.tabs.find((candidate) => candidate.id === id);
    if (!current || !tab) return;
    tab.controller.dispose();
    const tabs = current.tabs.filter((candidate) => candidate.id !== id);
    const index = current.tabs.indexOf(tab);
    const active =
      current.active !== id ? current.active : (tabs[Math.min(index, tabs.length - 1)]?.id ?? null);
    this.changed(tabs.length === 0 ? null : { ...current, tabs, active });
  }

  /** The thread was archived, deleted or left: its terminals are released. */
  releaseThread(machineId: string, threadId: string): void {
    if (this.thread(machineId, threadId)) this.releaseAll();
  }

  /** Every terminal of a machine (forgotten, or its pairing revoked). */
  releaseMachine(machineId: string): void {
    if (this.current?.machineId === machineId) this.releaseAll();
  }

  setMode(mode: Mode): void {
    for (const tab of this.current?.tabs ?? []) tab.controller.setMode(mode);
  }

  private releaseAll() {
    for (const tab of this.current?.tabs ?? []) tab.controller.dispose();
    this.changed(null);
  }
}

/** The app's one store: terminals outlive the screens that show them. */
export const terminalStore = new TerminalStore();
