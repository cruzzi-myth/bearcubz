import type { EffectDefinition } from '../fx/registry';
import type { EffectState } from '../fx/rack';

/** A name that is unique within a chain: additional copies carry their number. */
export const effectLabel = (effect: Pick<EffectState, 'uid'>, definition: Pick<EffectDefinition, 'name'>): string =>
  (effect.uid ? `${definition.name} ${effect.uid.split('~')[1]}` : definition.name);
