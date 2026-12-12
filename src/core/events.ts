/** Tiny synchronous event bus used to decouple simulation, story, ELIAS, UI and audio. */
export type Handler = (payload: any) => void;

export class EventBus {
  private handlers = new Map<string, Set<Handler>>();

  on(type: string, fn: Handler): () => void {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  emit(type: string, payload: any = {}): void {
    const set = this.handlers.get(type);
    if (set) for (const fn of [...set]) fn(payload);
    const any = this.handlers.get('*');
    if (any) for (const fn of [...any]) fn({ type, ...payload });
  }
}

/**
 * Event names used across the game. Payload shapes are documented inline.
 * Keeping them in one place makes it easy to see what ELIAS and the campaign react to.
 */
export const EV = {
  ARRIVED_SYSTEM: 'arrived-system', // {systemId}
  ARRIVED_BODY: 'arrived-body', // {systemId, bodyId}
  LANDED: 'landed', // {bodyId}
  LAUNCHED: 'launched', // {bodyId}
  JUMP_START: 'jump-start', // {from, to, distanceLy}
  MEASUREMENT: 'measurement', // {measurement}
  ANALYSIS: 'analysis', // {derived}
  HYPOTHESIS_CHANGED: 'hypothesis-changed', // {hypothesis, previous}
  DISCOVERY: 'discovery', // {discovery}
  PART_FAILED: 'part-failed', // {uid, defId, severity}
  PART_REPAIRED: 'part-repaired', // {uid}
  WARNING: 'warning', // {code, text}
  BURST: 'gw-burst', // {strain, t}
  CHAPTER_START: 'chapter-start', // {chapterId}
  OBJECTIVE_DONE: 'objective-done', // {chapterId, objectiveId}
  MESSAGE: 'message', // {message}
  INSTALLATION_BUILT: 'installation-built', // {installation}
  PROGRAM_REPORT: 'program-report', // {programId, text, data}
  SAMPLE: 'sample-collected', // {sample}
  STORY_EVENT: 'story-event', // {id}
  ELIAS_SAY: 'elias-say', // {text, lineId, mood}
  NOTIFY: 'notify', // {text, kind}
  MODE: 'mode', // {mode}
  PLAYER_INTERACT: 'player-interact', // {target}
} as const;
