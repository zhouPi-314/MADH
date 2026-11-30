import type { EventEnvelope } from '@madh/contracts';

export function mergeEvent(
  current: EventEnvelope[],
  incoming: EventEnvelope,
): EventEnvelope[] {
  if (current.some((event) => event.eventId === incoming.eventId)) {
    return current;
  }

  return [...current, incoming].sort(
    (left, right) => left.eventId - right.eventId,
  );
}
