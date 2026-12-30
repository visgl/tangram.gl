// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {isGlobalStateChanged, type BasemapGlobalState} from './global-state';
import {getZoomBucket} from './style-accessor';
import {
  bindStyleGlobalState,
  compileStylePropertyValue,
  getBoundGlobalState,
  getStylePropertyDefault,
  getStylePropertyReference,
  type StyleRootName
} from './style-expression';
import type {ResolvedBasemapStyle, ResolvedBasemapStyleLayer} from './style-resolver';

/** A style's `transition`, or a `<property>-transition` value: times in milliseconds. */
export type StyleTransitionOptions = {
  /** The time the change takes. */
  duration?: number;
  /** The time before the change starts. */
  delay?: number;
};

/** The transition of a style without a `transition`, as in the style specification. */
export const DEFAULT_STYLE_TRANSITION = {duration: 300, delay: 0} as const;

const TRANSITION_SUFFIX = '-transition';

/**
 * The sky that MapLibre GL JS draws for a style without `sky`: nothing of it shows. A sky that the
 * style adds or removes fades from or to these values.
 */
const NO_SKY = {
  'sky-color': 'transparent',
  'horizon-color': 'transparent',
  'fog-color': 'transparent',
  'fog-ground-blend': 1,
  'atmosphere-blend': 0
} as const;

/** The specification of a style property (see `getStylePropertyReference`). */
type PropertyReference = ReturnType<typeof getStylePropertyReference>;

/** Values by property name, with their `<property>-transition` options. */
type StyleValues = Readonly<Record<string, unknown>>;

/** An object of a style whose values change over a transition. */
type TransitionSource = {
  /** The `light` or `sky` of the style, or undefined for the `paint` of a style layer. */
  root?: StyleRootName;
  values: StyleValues;
  /** The global state that the values read, or else the one that the values before them read. */
  globalState: BasemapGlobalState | undefined;
};

/** A value that a step shows. */
type TransitionSample = {
  /** The value to draw, as a style gives it. Undefined is the default. */
  input: unknown;
  /**
   * The evaluated value, which interpolates: undefined for a per-feature value, and null for no
   * value and no default, as a fill without `fill-outline-color` has.
   */
  evaluated: unknown;
};

/**
 * One change of a value: from the value that `prior` shows to its own value, between `begin` and
 * `end`. A step without a `prior` shows its own value.
 */
type TransitionStep = {
  /** The specification of the property. */
  reference: PropertyReference;
  /** The step's own value at a zoom. */
  getSample: (zoom: number) => TransitionSample;
  /** Whether the value is per feature: a change to it is not interpolated. */
  isFeatureDependent: boolean;
  /** The step that shows the value before the change, or null when the change is complete. */
  prior: TransitionStep | null;
  /** The time the change starts, on the clock of `StyleTransitions`. */
  begin: number;
  /** The time the change is complete. */
  end: number;
};

/** The last step of each value of an object that changes, by property name. */
type TransitionSteps = Map<string, TransitionStep>;

/**
 * The cubic ease-in-out curve of a transition: slow at the two ends and fast in the middle. It
 * gives 0 at `t <= 0` and 1 at `t >= 1`.
 */
export function easeTransition(t: number): number {
  if (t <= 0) {
    return 0;
  }
  if (t >= 1) {
    return 1;
  }
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/**
 * The duration and delay of a change of `propertyName` in `values`, the paint of a style layer or a
 * `light` or `sky`: the `<property>-transition` of the values, then the style's `transition`, then
 * `DEFAULT_STYLE_TRANSITION`, field by field. A value that is not a finite number of 0 or more is
 * not used.
 */
export function getTransitionOptions(
  styleTransition: unknown,
  values: StyleValues | undefined,
  propertyName: string
): Required<StyleTransitionOptions> {
  const options: Required<StyleTransitionOptions> = {...DEFAULT_STYLE_TRANSITION};
  for (const source of [styleTransition, values?.[`${propertyName}${TRANSITION_SUFFIX}`]]) {
    if (source && typeof source === 'object') {
      for (const key of ['duration', 'delay'] as const) {
        const value = (source as StyleTransitionOptions)[key];
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          options[key] = value;
        }
      }
    }
  }
  return options;
}

function isStyleValues(value: unknown): value is StyleValues {
  return Boolean(value) && typeof value === 'object';
}

/** Whether the property of `reference` cross-fades between zooms, such as a pattern. */
function isCrossFaded(reference: PropertyReference): boolean {
  return String(reference?.['property-type']).startsWith('cross-faded');
}

/**
 * The value `t` of the way from `from` to `to`, two evaluated values of the property of `reference`
 * (see `TransitionSample`), as MapLibre GL JS gives it in its transitions:
 *
 * - Numbers interpolate linearly, and so does each number of two arrays of the same length. Colors,
 *   `[r, g, b, a]` with RGB in 0-255 and alpha in 0-1, thus interpolate in RGB with alpha not
 *   premultiplied.
 * - An array of another length, such as a list of hillshade colors with one color more, gives `to`.
 * - No value (null) at one of the ends gives no value.
 * - A per-feature value, and a cross-faded property, such as `line-dasharray`, give undefined: they
 *   show `from` until the end of the transition.
 */
export function interpolateStyleValue(
  reference: PropertyReference,
  from: unknown,
  to: unknown,
  t: number
): unknown {
  if (isCrossFaded(reference) || from === undefined) {
    return undefined;
  }
  if (typeof from === 'number' && typeof to === 'number') {
    return from + (to - from) * t;
  }
  if (Array.isArray(from) && Array.isArray(to)) {
    return from.length === to.length
      ? from.map((value, index) => interpolateStyleValue(reference, value, to[index], t))
      : to;
  }
  return null;
}

function isNumbers(value: unknown, length?: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === (length ?? value.length) &&
    value.every(item => Number.isFinite(item))
  );
}

/** Whether an evaluated value has the type of the property of `reference`. A constant can have any. */
function isValueOfType(reference: PropertyReference, value: unknown): boolean {
  switch (reference?.type) {
    case 'number':
      return Number.isFinite(value);
    case 'color':
      return isNumbers(value, 4);
    case 'colorArray':
      return Array.isArray(value) && value.every(color => isNumbers(color, 4));
    case 'array':
      return isNumbers(value, reference.length as number | undefined);
    default:
      return true;
  }
}

function toStyleColor([r, g, b, a]: number[]): string {
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a})`;
}

/** An evaluated value of the property of `reference` (see `TransitionSample`), as a style gives it. */
function toStyleValue(reference: PropertyReference, value: any): unknown {
  if (value === null) {
    return undefined;
  }
  switch (reference?.type) {
    case 'color':
      return toStyleColor(value);
    case 'colorArray':
      return value.map(toStyleColor);
    default:
      return value;
  }
}

/**
 * What a step shows at `now` and `zoom`, as MapLibre GL JS evaluates a transitioning value:
 * the prior value before `begin`, the new value from `end`, and between them the prior value eased
 * to the new value (see `interpolateStyleValue`). A change to a per-feature value is complete at
 * once. A complete step lets go of its prior steps.
 */
function sampleStep(step: TransitionStep, zoom: number, now: number): TransitionSample {
  if (step.prior && (now >= step.end || step.isFeatureDependent)) {
    step.prior = null;
  }
  if (!step.prior) {
    return step.getSample(zoom);
  }
  const prior = sampleStep(step.prior, zoom, now);
  if (now < step.begin) {
    return prior;
  }
  const {reference} = step;
  const t = easeTransition((now - step.begin) / (step.end - step.begin));
  const to = step.getSample(zoom).evaluated;
  const evaluated = interpolateStyleValue(reference, prior.evaluated, to, t);
  return evaluated === undefined
    ? prior
    : {input: toStyleValue(reference, evaluated), evaluated};
}

/** A copy of an expression that reads `globalState` in each layer that has it. */
function copyWithGlobalState(value: unknown, globalState: BasemapGlobalState): unknown[] {
  const copy = [...(value as unknown[])];
  bindStyleGlobalState(copy, globalState);
  return copy;
}

/**
 * A step that shows the value of `propertyName` in `source` from the start. As in MapLibre GL JS,
 * the value keeps the global state of `source` when the state changes, except a per-feature value,
 * which reads the state of the layer that draws it.
 */
function createStep(
  {root, values, globalState}: TransitionSource,
  propertyName: string
): TransitionStep {
  const reference = getStylePropertyReference(propertyName, root);
  const defaultValue = getStylePropertyDefault(propertyName, root) ?? null;
  const value = values[propertyName];
  const property =
    value === undefined ? null : compileStylePropertyValue(propertyName, value, globalState, root);
  const isFeatureDependent = Boolean(property?.isFeatureDependent);
  // The state to keep. A cross-faded value stays an expression, because a pattern also reads the
  // images of the sprite. Another value is drawn as its result: the update triggers of the labels
  // contain the JSON of a value, but not its own state.
  const ownState = property?.isGlobalStateDependent ? globalState : undefined;
  const isDrawnAsResult = Boolean(ownState) && !isCrossFaded(reference);
  const input = ownState && !isDrawnAsResult ? copyWithGlobalState(value, ownState) : value;

  const getSample = (zoom: number): TransitionSample => {
    if (!property) {
      return {input: undefined, evaluated: defaultValue};
    }
    if (isFeatureDependent) {
      return {input: value, evaluated: undefined};
    }
    // The layers draw the light at the style zoom step, and the default for a value of a wrong type.
    let evaluated = property.evaluateForTransition(root === 'light' ? getZoomBucket(zoom) : zoom);
    if (!isValueOfType(reference, evaluated)) {
      evaluated = defaultValue;
    }
    return {input: isDrawnAsResult ? toStyleValue(reference, evaluated) : input, evaluated};
  };
  return {reference, getSample, isFeatureDependent, prior: null, begin: -Infinity, end: -Infinity};
}

/** Whether a value draws the same in two objects: it is the same, and so is the state it reads. */
function isSameValue(
  previous: TransitionSource,
  next: TransitionSource,
  propertyName: string
): boolean {
  const [from, to] = [previous.values[propertyName], next.values[propertyName]];
  return (
    (from === to || JSON.stringify(from) === JSON.stringify(to)) &&
    !isGlobalStateChanged(to, previous.globalState, next.globalState)
  );
}

/**
 * Adds to `steps` the changes at `now` from `previous` to `next`, two states of one object. Each
 * value that changes starts from what it shows at `now`: a change that runs goes on below the new
 * one. A property that the specification does not mark with `transition: true` changes at once.
 */
function addTransitionSteps(
  steps: TransitionSteps,
  previous: TransitionSource,
  next: TransitionSource,
  styleTransition: unknown,
  now: number
): void {
  if (previous.values === next.values && previous.globalState === next.globalState) {
    return;
  }
  for (const name of new Set([...Object.keys(previous.values), ...Object.keys(next.values)])) {
    if (name.endsWith(TRANSITION_SUFFIX) || isSameValue(previous, next, name)) {
      continue;
    }
    const {duration, delay} = getTransitionOptions(styleTransition, next.values, name);
    const reference = getStylePropertyReference(name, next.root);
    if (reference?.transition !== true || !(duration + delay > 0)) {
      steps.delete(name);
      continue;
    }
    const begin = now + delay;
    const prior = steps.get(name) ?? createStep(previous, name);
    steps.set(name, {...createStep(next, name), prior, begin, end: begin + duration});
  }
}

/**
 * The key of a style layer in `getTransitionSources`. A layer with the same id but another type,
 * source or source layer is a new layer, as in MapLibre GL JS, which removes the old one.
 */
function getLayerKey(layer: ResolvedBasemapStyleLayer): string {
  return JSON.stringify([layer.type, layer.source, layer['source-layer'], layer.id]);
}

/**
 * The objects of a style whose values change over a transition: the paint of each style layer (see
 * `getLayerKey`), its `light` and its `sky`. `previous` has the objects of the style before it.
 */
function getTransitionSources(
  style: ResolvedBasemapStyle,
  previous: Map<string, TransitionSource> | undefined
): Map<string, TransitionSource> {
  const sources = new Map<string, TransitionSource>();
  for (const layer of style.layers) {
    sources.set(getLayerKey(layer), {
      values: layer.paint ?? {},
      globalState: getBoundGlobalState(layer)
    });
  }
  const {light, sky} = style;
  sources.set('light', {
    root: 'light',
    values: isStyleValues(light) ? light : {},
    globalState: getBoundGlobalState(light)
  });
  sources.set('sky', {
    root: 'sky',
    // As in MapLibre GL JS, the other values stay while the sky fades out.
    values: isStyleValues(sky) ? sky : {...previous?.get('sky')?.values, ...NO_SKY},
    globalState: getBoundGlobalState(sky)
  });
  return sources;
}

/**
 * The transitions of a basemap, as MapLibre GL JS runs them when a style changes by diff or its
 * global state changes: a paint value, or a value of the style's `light` or `sky`, that changes goes
 * from its old value to its new value over the `duration` of its `<property>-transition`, or else of
 * the style's `transition` (300 ms by default), after its `delay`. Numbers and colors interpolate on
 * the ease-in-out curve of `easeTransition`. Other values, such as strings, change at the end, and a
 * new per-feature value draws at once.
 *
 * `apply` gives the style to draw: each layer with a transition takes a copy of its paint with
 * the values of the moment. The copy of a layer is the same object for the whole transition and
 * after it, so that the caches of the layer's filtered features stay valid.
 */
export class StyleTransitions {
  /** The transitions of each object of the style (see `getTransitionSources`). */
  private steps = new Map<string, TransitionSteps>();
  /** The layer drawn for each style layer that had a transition. */
  private drawnLayers = new WeakMap<ResolvedBasemapStyleLayer, ResolvedBasemapStyleLayer>();
  /** The last style that `apply` got, its objects, and the style that `apply` gave for it. */
  private applied: {
    style: ResolvedBasemapStyle;
    sources: Map<string, TransitionSource>;
    drawn: ResolvedBasemapStyle;
  } | null = null;

  /** Whether a transition has not drawn its final value yet. */
  get isActive(): boolean {
    return this.steps.size > 0;
  }

  /**
   * The style to draw at `now` and `zoom`: `style`, with the values of the moment of its
   * transitions. Without transitions, it is `style`. A style that is not the one of the last call
   * starts the transitions of the values that it changes: each starts from what the style showed at
   * `now`. A new layer has no transitions (see `getLayerKey`). The first style draws at once.
   */
  apply(style: ResolvedBasemapStyle, zoom: number, now: number): ResolvedBasemapStyle {
    const isNewStyle = this.applied?.style !== style;
    if (!this.applied || isNewStyle) {
      const sources = getTransitionSources(style, this.applied?.sources);
      this.startTransitions(this.applied?.sources, sources, style.transition, now);
      this.applied = {style, sources, drawn: style};
    }
    const {applied} = this;
    const keys = [...this.steps.keys()];
    if (!isNewStyle && keys.every(key => key === 'sky' || key === 'light')) {
      // While only the sky or the light changes, the drawn style stays the same object: for a new
      // one, the tile sublayers are made again. They do not draw the sky, and they read the light at
      // each draw (see `BasemapLayer.updateExtrusionLight`).
      if (this.steps.has('sky')) {
        applied.drawn.sky = this.getValues('sky', zoom, now) ?? style.sky;
      }
      if (this.steps.has('light')) {
        applied.drawn.light = this.getValues('light', zoom, now) ?? style.light;
      }
      return applied.drawn;
    }
    const layers = style.layers.map(layer => this.getDrawnLayer(layer, zoom, now));
    const light = this.getValues('light', zoom, now) ?? style.light;
    const sky = this.getValues('sky', zoom, now) ?? style.sky;
    const isSame =
      light === style.light &&
      sky === style.sky &&
      layers.every((layer, index) => layer === style.layers[index]);
    applied.drawn = isSame ? style : {...style, layers, light, sky};
    return applied.drawn;
  }

  /** Starts the transitions of a change of the style at `now` (see `addTransitionSteps`). */
  private startTransitions(
    previous: Map<string, TransitionSource> | undefined,
    next: Map<string, TransitionSource>,
    styleTransition: unknown,
    now: number
  ): void {
    const running = this.steps;
    this.steps = new Map();
    for (const [key, source] of next) {
      const previousSource = previous?.get(key);
      if (previousSource) {
        // An old value can read the state until the end of its transition.
        source.globalState ??= previousSource.globalState;
        const steps: TransitionSteps = running.get(key) ?? new Map();
        addTransitionSteps(steps, previousSource, source, styleTransition, now);
        if (steps.size) {
          this.steps.set(key, steps);
        }
      }
    }
  }

  /**
   * The values to draw for an object of the style (see `getTransitionSources`), or null when it has
   * no transition. A transition that is complete is removed.
   */
  private getValues(key: string, zoom: number, now: number): Record<string, unknown> | null {
    const steps = this.steps.get(key);
    const source = this.applied?.sources.get(key);
    if (!steps || !source) {
      return null;
    }
    const values: Record<string, unknown> = {...source.values};
    for (const [name, step] of steps) {
      const {input} = sampleStep(step, zoom, now);
      if (!step.prior) {
        steps.delete(name);
      } else if (input === undefined) {
        delete values[name];
      } else {
        values[name] = input;
      }
    }
    if (!steps.size) {
      this.steps.delete(key);
      return null;
    }
    if (source.globalState) {
      // The values without a transition read the state as before.
      bindStyleGlobalState(values, source.globalState);
    }
    return values;
  }

  /** The layer to draw for a style layer: itself, or its copy once it has had a transition. */
  private getDrawnLayer(
    layer: ResolvedBasemapStyleLayer,
    zoom: number,
    now: number
  ): ResolvedBasemapStyleLayer {
    const key = getLayerKey(layer);
    const paint = this.getValues(key, zoom, now);
    let drawn = this.drawnLayers.get(layer);
    if (!drawn) {
      if (!paint) {
        return layer;
      }
      drawn = {...layer};
      const globalState = this.applied?.sources.get(key)?.globalState;
      if (globalState) {
        bindStyleGlobalState(drawn, globalState);
      }
      this.drawnLayers.set(layer, drawn);
    }
    drawn.paint = paint ?? layer.paint;
    return drawn;
  }
}
