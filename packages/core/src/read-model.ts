import type { Envelope } from '@radar/contracts';
import { emptyProjection, project } from './projection.js';
import type { EventStore } from './store.js';

// Each consumer owns its accumulator. Only a completely applied batch advances the cursor.
export function followEvents<S>(
  source: Pick<EventStore, 'readFrom'>,
  initial: () => S,
  apply: (state: S, events: Envelope[]) => S,
) {
  let state = initial();
  let cursor = 0;
  return () => {
    const events = source.readFrom(cursor + 1);
    if (events.length) {
      try {
        state = apply(state, events);
        cursor = events[events.length - 1]!.seq;
      } catch (error) {
        // A mutable reducer may have processed part of a rejected event.
        state = initial();
        cursor = 0;
        throw error;
      }
    }
    return state;
  };
}

export function followProjection(source: Pick<EventStore, 'readFrom'>) {
  return followEvents(source, emptyProjection, (state, events) => events.reduce(project, state));
}
