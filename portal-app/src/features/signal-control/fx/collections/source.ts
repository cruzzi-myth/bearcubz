/** One collection effect's GLSL. `top`: uniforms and helpers. `body`: inside effect(uv). `surface`: its simulation step. */
export type EffectSource = { top: string; body: string; surface?: string };
