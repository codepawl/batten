import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import {
  buildDitherCosmos,
  getEffortDitherProfileForRatio,
  resolveEffortDitherLevel,
} from "../../../lib/effort-dither";
import type { ReasoningEffort } from "../../../lib/types";
import { battenStore } from "../../../state/store";

export function EffortDitherSlider(props: {
  effortOptions: ReasoningEffort[];
  activeEffortIndex: number;
  activeEffortLabel: string;
}) {
  const maxEffortIndex = createMemo(() => Math.max(0, props.effortOptions.length - 1));
  const ditherCosmos = buildDitherCosmos(2026);
  const [dragRatio, setDragRatio] = createSignal<number | null>(null);

  let sliderTrackRef: HTMLDivElement | undefined;
  let deepStreamRef: SVGGElement | undefined;
  let fastTrailStreamRef: SVGGElement | undefined;
  let fastHeadStreamRef: SVGGElement | undefined;
  const orbiterRefs: Array<SVGGElement | undefined> = [];

  const displayRatio = createMemo(() => {
    const dragging = dragRatio();
    if (dragging !== null) {
      return dragging;
    }
    const maxIndex = maxEffortIndex();
    return maxIndex > 0 ? props.activeEffortIndex / maxIndex : 0;
  });

  const cosmosEnergyLevel = createMemo(() => resolveEffortDitherLevel(displayRatio()));
  const cosmosProfile = createMemo(() => getEffortDitherProfileForRatio(displayRatio()));

  // Drive stream and orbiter motion with phase-continuous velocity damping so switching
  // effort smoothly accelerates/decelerates without teleporting stars or orbiters.
  createEffect(() => {
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      return;
    }

    let rafId = 0;
    let lastTimestampMs: number | null = null;
    let isPaused = typeof document !== "undefined" && document.hidden;
    let fastOffsetPx = 0;
    let deepOffsetPx = 0;
    let orbitAngleDeg = 0;

    const initialProfile = untrack(cosmosProfile);
    let fastSpeedPxPerSec = ditherCosmos.width / initialProfile.fastDurationSec;
    let deepSpeedPxPerSec = ditherCosmos.width / initialProfile.deepDurationSec;
    let orbitSpeedDegPerSec = 360 / initialProfile.orbitPeriodSec;

    const applyTransforms = () => {
      const fastTransform = `translate3d(${-fastOffsetPx}px, 0, 0)`;
      const deepTransform = `translate3d(${-deepOffsetPx}px, 0, 0)`;
      if (deepStreamRef) {
        deepStreamRef.style.transform = deepTransform;
      }
      if (fastTrailStreamRef) {
        fastTrailStreamRef.style.transform = fastTransform;
      }
      if (fastHeadStreamRef) {
        fastHeadStreamRef.style.transform = fastTransform;
      }
      for (let index = 0; index < ditherCosmos.orbiters.length; index += 1) {
        const orbiter = ditherCosmos.orbiters[index];
        const orbiterNode = orbiterRefs[index];
        if (!orbiter || !orbiterNode) {
          continue;
        }
        const angleDeg = orbiter.phaseFraction * 360 + orbitAngleDeg;
        orbiterNode.style.transform = `rotate(${angleDeg}deg) translate3d(${orbiter.orbitRadius}px, 0, 0) rotate(${-angleDeg}deg)`;
      }
    };

    applyTransforms();

    const tick = (timestampMs: number) => {
      if (isPaused) {
        rafId = 0;
        return;
      }
      if (lastTimestampMs === null) {
        lastTimestampMs = timestampMs;
      }
      const deltaSec = Math.min(0.05, Math.max(0, (timestampMs - lastTimestampMs) / 1000));
      lastTimestampMs = timestampMs;

      const targetProfile = untrack(cosmosProfile);
      const targetFastSpeed = ditherCosmos.width / targetProfile.fastDurationSec;
      const targetDeepSpeed = ditherCosmos.width / targetProfile.deepDurationSec;
      const targetOrbitSpeed = 360 / targetProfile.orbitPeriodSec;
      const damping = 1 - Math.exp(-deltaSec * 6.5);

      fastSpeedPxPerSec += (targetFastSpeed - fastSpeedPxPerSec) * damping;
      deepSpeedPxPerSec += (targetDeepSpeed - deepSpeedPxPerSec) * damping;
      orbitSpeedDegPerSec += (targetOrbitSpeed - orbitSpeedDegPerSec) * damping;

      fastOffsetPx = (fastOffsetPx + fastSpeedPxPerSec * deltaSec) % ditherCosmos.width;
      deepOffsetPx = (deepOffsetPx + deepSpeedPxPerSec * deltaSec) % ditherCosmos.width;
      orbitAngleDeg = (orbitAngleDeg - orbitSpeedDegPerSec * deltaSec) % 360;

      applyTransforms();
      rafId = requestAnimationFrame(tick);
    };

    const handleVisibilityChange = () => {
      if (typeof document === "undefined") {
        return;
      }
      isPaused = document.hidden;
      if (isPaused) {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        lastTimestampMs = null;
      } else if (rafId === 0) {
        lastTimestampMs = null;
        rafId = requestAnimationFrame(tick);
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (!isPaused) {
      rafId = requestAnimationFrame(tick);
    }
    onCleanup(() => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
      }
    });
  });

  const ratioFromClientX = (clientX: number): number => {
    const rect = sliderTrackRef?.getBoundingClientRect();
    if (!rect || rect.width <= 28) {
      return 0;
    }
    const raw = (clientX - (rect.left + 14)) / (rect.width - 28);
    return Math.max(0, Math.min(1, raw));
  };

  const applyEffortIndex = (indexValue: number) => {
    const options = props.effortOptions;
    const maxIndex = options.length - 1;
    if (maxIndex < 0) {
      return;
    }
    const clampedIndex = Math.max(0, Math.min(maxIndex, Math.round(indexValue)));
    const nextEffort = options[clampedIndex];
    if (!nextEffort) {
      return;
    }
    battenStore.selectSessionEffort(nextEffort);
  };

  const handleSliderPointerDown = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const maxIndex = maxEffortIndex();
    const ratio = ratioFromClientX(event.clientX);
    setDragRatio(ratio);
    applyEffortIndex(Math.round(ratio * maxIndex));
  };

  const handleSliderPointerMove = (event: PointerEvent) => {
    if (dragRatio() === null) {
      return;
    }
    const maxIndex = maxEffortIndex();
    const ratio = ratioFromClientX(event.clientX);
    setDragRatio(ratio);
    applyEffortIndex(Math.round(ratio * maxIndex));
  };

  const handleSliderPointerEnd = () => {
    const currentRatio = dragRatio();
    if (currentRatio === null) {
      return;
    }
    const maxIndex = maxEffortIndex();
    applyEffortIndex(Math.round(currentRatio * maxIndex));
    setDragRatio(null);
  };

  return (
    <div class="batten-effort-track-wrap py-1">
      <div
        ref={sliderTrackRef}
        title={props.activeEffortLabel}
        onPointerDown={handleSliderPointerDown}
        onPointerMove={handleSliderPointerMove}
        onPointerUp={handleSliderPointerEnd}
        onPointerCancel={handleSliderPointerEnd}
        class={`batten-effort-track h-6 rounded-pill bg-surface-2 relative flex items-center select-none overflow-visible touch-none ${
          dragRatio() !== null ? "cursor-grabbing batten-effort-track--dragging" : "cursor-grab"
        }`}
      >
        <div
          data-effort-energy={cosmosEnergyLevel()}
          class={`batten-effort-fill absolute inset-y-0 left-0 rounded-pill overflow-hidden pointer-events-none${
            dragRatio() !== null ? " batten-effort-dragging" : ""
          }`}
          style={{
            width: `calc(20px + (100% - 24px) * ${displayRatio()})`,
            opacity: displayRatio() > 0.001 ? "1" : "0",
          }}
        >
          <span class="batten-effort-tint batten-effort-tint--medium" aria-hidden="true" />
          <span class="batten-effort-tint batten-effort-tint--high" aria-hidden="true" />
          <span class="batten-effort-tint batten-effort-tint--ultra" aria-hidden="true" />
          <svg
            class="batten-effort-cosmos"
            viewBox={`0 0 ${ditherCosmos.width} ${ditherCosmos.height}`}
            preserveAspectRatio="xMinYMid slice"
            aria-hidden="true"
          >
            <defs>
              <filter id="batten-dither-motion-blur" x="-10%" y="-20%" width="120%" height="140%">
                <feGaussianBlur in="SourceGraphic" stdDeviation="0.85 0.12" />
              </filter>
              <filter id="batten-dither-head-blur" x="-10%" y="-20%" width="120%" height="140%">
                <feGaussianBlur in="SourceGraphic" stdDeviation="0.35 0.05" />
              </filter>
            </defs>
            <g
              ref={deepStreamRef}
              class="batten-cosmos-stream"
              filter="url(#batten-dither-motion-blur)"
            >
              <For each={ditherCosmos.deepStreaks}>
                {(streak) => (
                  <g
                    class="batten-cosmos-item"
                    data-visible={streak.rank < cosmosProfile().deepCount ? "true" : "false"}
                  >
                    <rect
                      class={`batten-dither-star batten-dither-px--${streak.tone}`}
                      x={streak.x}
                      y={streak.y}
                      width={streak.headSize}
                      height={streak.headSize}
                      style={{
                        "--s-opacity": String(streak.opacity),
                        "--s-dur": `${streak.twinkleDurationSec}s`,
                        "--s-delay": `${streak.twinkleDelaySec}s`,
                      }}
                    />
                    <rect
                      class={`batten-dither-star batten-dither-px--${streak.tone}`}
                      x={streak.x + ditherCosmos.width}
                      y={streak.y}
                      width={streak.headSize}
                      height={streak.headSize}
                      style={{
                        "--s-opacity": String(streak.opacity),
                        "--s-dur": `${streak.twinkleDurationSec}s`,
                        "--s-delay": `${streak.twinkleDelaySec}s`,
                      }}
                    />
                    <For each={streak.trail}>
                      {(segment) => (
                        <>
                          <rect
                            class={`batten-dither-px--${streak.tone}`}
                            x={streak.x + segment.dx}
                            y={streak.y + segment.dy}
                            width={segment.width}
                            height={segment.height}
                            opacity={segment.opacity}
                          />
                          <rect
                            class={`batten-dither-px--${streak.tone}`}
                            x={streak.x + segment.dx + ditherCosmos.width}
                            y={streak.y + segment.dy}
                            width={segment.width}
                            height={segment.height}
                            opacity={segment.opacity}
                          />
                        </>
                      )}
                    </For>
                  </g>
                )}
              </For>
            </g>
            <g
              ref={fastTrailStreamRef}
              class="batten-cosmos-stream"
              filter="url(#batten-dither-motion-blur)"
            >
              <For each={ditherCosmos.fastStreaks}>
                {(streak) => (
                  <g
                    class="batten-cosmos-item"
                    data-visible={streak.rank < cosmosProfile().fastCount ? "true" : "false"}
                  >
                    <For each={streak.trail}>
                      {(segment) => (
                        <>
                          <rect
                            class={`batten-dither-px--${streak.tone}`}
                            x={streak.x + segment.dx}
                            y={streak.y + segment.dy}
                            width={segment.width}
                            height={segment.height}
                            opacity={segment.opacity}
                          />
                          <rect
                            class={`batten-dither-px--${streak.tone}`}
                            x={streak.x + segment.dx + ditherCosmos.width}
                            y={streak.y + segment.dy}
                            width={segment.width}
                            height={segment.height}
                            opacity={segment.opacity}
                          />
                        </>
                      )}
                    </For>
                  </g>
                )}
              </For>
            </g>
            <g
              ref={fastHeadStreamRef}
              class="batten-cosmos-stream"
              filter="url(#batten-dither-head-blur)"
            >
              <For each={ditherCosmos.fastStreaks}>
                {(streak) => (
                  <g
                    class="batten-cosmos-item"
                    data-visible={streak.rank < cosmosProfile().fastCount ? "true" : "false"}
                  >
                    <rect
                      class={`batten-dither-star batten-dither-px--${streak.tone}`}
                      x={streak.x}
                      y={streak.y}
                      width={streak.headSize}
                      height={streak.headSize}
                      style={{
                        "--s-opacity": String(streak.opacity),
                        "--s-dur": `${streak.twinkleDurationSec}s`,
                        "--s-delay": `${streak.twinkleDelaySec}s`,
                      }}
                    />
                    <rect
                      class={`batten-dither-star batten-dither-px--${streak.tone}`}
                      x={streak.x + ditherCosmos.width}
                      y={streak.y}
                      width={streak.headSize}
                      height={streak.headSize}
                      style={{
                        "--s-opacity": String(streak.opacity),
                        "--s-dur": `${streak.twinkleDurationSec}s`,
                        "--s-delay": `${streak.twinkleDelaySec}s`,
                      }}
                    />
                  </g>
                )}
              </For>
            </g>
            <For each={ditherCosmos.orbiters}>
              {(orbiter, orbiterIndex) => (
                <g transform={`translate(${orbiter.cx}, ${orbiter.cy})`}>
                  <g
                    class="batten-cosmos-item"
                    data-visible={orbiter.rank < cosmosProfile().orbiterCount ? "true" : "false"}
                  >
                    <g
                      ref={(node) => {
                        orbiterRefs[orbiterIndex()] = node;
                      }}
                      class="batten-cosmos-orbiter"
                      data-orbiter={orbiter.id}
                      filter="url(#batten-dither-head-blur)"
                      style={{
                        transform: `rotate(${orbiter.phaseFraction * 360}deg) translate3d(${orbiter.orbitRadius}px, 0, 0) rotate(${-(orbiter.phaseFraction * 360)}deg)`,
                      }}
                    >
                      <rect
                        class={`batten-dither-px--${orbiter.tone}`}
                        x={orbiter.size / 2 + 1}
                        y={-0.5}
                        width={1.5}
                        height={1}
                        opacity={0.34}
                      />
                      <rect
                        class={`batten-dither-px--${orbiter.tone}`}
                        x={-orbiter.size / 2}
                        y={-orbiter.size / 2}
                        width={orbiter.size}
                        height={orbiter.size}
                        opacity={0.96}
                      />
                    </g>
                  </g>
                </g>
              )}
            </For>
          </svg>
        </div>
        <For each={props.effortOptions}>
          {(_option, dotIndex) => {
            const dotRatio = () => (maxEffortIndex() > 0 ? dotIndex() / maxEffortIndex() : 0);
            const showDot = () => dotRatio() > displayRatio() + 0.03;
            return (
              <Show when={showDot()}>
                <span
                  style={{
                    left: `calc(14px + (100% - 28px) * ${dotRatio()})`,
                  }}
                  class="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-1 h-1 rounded-pill bg-fg/35 pointer-events-none"
                />
              </Show>
            );
          }}
        </For>
        <span
          style={{ left: `calc(14px + (100% - 28px) * ${displayRatio()})` }}
          class={`batten-effort-thumb absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-pill pointer-events-none${
            dragRatio() === null ? " batten-effort-thumb--smooth" : ""
          }`}
        />
        <input
          type="range"
          min="0"
          max={String(maxEffortIndex())}
          step="1"
          value={props.activeEffortIndex}
          aria-label="Reasoning effort"
          aria-valuetext={props.activeEffortLabel}
          onInput={(event) => applyEffortIndex(Number(event.currentTarget.value))}
          class="absolute inset-0 w-full h-full opacity-0 pointer-events-none m-0"
        />
      </div>
      <div class="mt-1.5 flex items-center justify-between px-1 text-[10.5px] select-none">
        <For each={props.effortOptions}>
          {(option, idx) => (
            <button
              type="button"
              onClick={() => applyEffortIndex(idx())}
              class={`rounded-control px-1 py-0.5 capitalize transition-colors ${
                idx() === props.activeEffortIndex
                  ? "text-fg font-medium"
                  : "text-muted hover:text-fg"
              }`}
            >
              {option === "medium" ? "Med" : option}
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
