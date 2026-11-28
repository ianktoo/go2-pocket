/**
 * Show mode: named, hand-written routines. No language model involved, so they
 * behave identically every time. They go through the same validator and
 * sequencer as AI plans, so every safety rule applies to them too.
 */

import { validatePlan, type ValidatedPlan } from './skills';
import type { Posture } from './robot-port';

export interface Routine {
  id: string;
  name: string;
  blurb: string;
  say: string;
  steps: Array<Record<string, unknown>>;
}

export const ROUTINES: Routine[] = [
  {
    id: 'entrance', name: 'Grand Entrance', blurb: 'Stand, wave, heart, sit pretty',
    say: 'Ladies, gentlemen, and kittens: I have arrived.',
    steps: [{ skill: 'stand' }, { skill: 'hello' }, { skill: 'heart' }, { skill: 'sit' }],
  },
  {
    id: 'catwalk', name: 'Cat Walk', blurb: 'Strut forward, spin, strut back',
    say: 'Watch the strut. I was born for the runway.',
    steps: [
      { skill: 'stand' }, { skill: 'walk', meters: 1 }, { skill: 'turn', degrees: 180, direction: 'left' },
      { skill: 'walk', meters: 1 }, { skill: 'turn', degrees: 180, direction: 'right' }, { skill: 'sit' },
    ],
  },
  {
    id: 'bow', name: 'Cat Stretch', blurb: 'A long, elegant stretch',
    say: 'A true cat stretches before every performance.',
    steps: [{ skill: 'stand' }, { skill: 'stretch' }, { skill: 'wait', seconds: 1 }, { skill: 'sit' }],
  },
  {
    id: 'sayhi', name: 'Say Hi', blurb: 'Wave and sit',
    say: 'Hi there! High five?',
    steps: [{ skill: 'stand' }, { skill: 'hello' }, { skill: 'sit' }],
  },
  {
    id: 'lovely', name: 'Show Some Love', blurb: 'Heart, then a wave',
    say: 'Everybody gets a heart tonight.',
    steps: [{ skill: 'stand' }, { skill: 'heart' }, { skill: 'hello' }, { skill: 'sit' }],
  },
  {
    id: 'curtain', name: 'Curtain Call', blurb: 'Wave, stretch, big dance finish',
    say: 'Thank you, thank you. One more number!',
    steps: [{ skill: 'stand' }, { skill: 'hello' }, { skill: 'stretch' }, { skill: 'dance_1' }],
  },
];

export function planForRoutine(id: string, posture: Posture, stationary = false): ValidatedPlan {
  const r = ROUTINES.find(x => x.id === id);
  if (!r) return { ok: false, errors: [`No routine "${id}".`], say: '' };
  return validatePlan({ say: r.say, steps: r.steps }, posture, { stationary });
}
