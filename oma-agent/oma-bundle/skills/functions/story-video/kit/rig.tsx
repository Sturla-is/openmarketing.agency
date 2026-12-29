// The acting parts of a story film: faces, blinks, breathing, arms that bend, a mouth that follows the voice.
// Copy this file to src/films/main/rig.tsx of a Cinetic project. The body of each character is drawn for its film.
//
// The blink gaps, the idle layers with their own periods and the ducked music are adapted from
// lubomier/explainer-video-skill (MIT, see LICENSE.txt), rewritten for Cinetic's engine.
import React, { useId } from 'react';
import { Audio, Sequence, interpolate, staticFile, useVideoConfig } from '#engine';
import { mix, rand } from '../../kit';

// ------------------------------------------------------------------------------------------------ voice

/** What scripts/voice.py lay writes. Frames count from the start of the film. */
export type VoiceFile = { fps: number; lines: Record<string, { who?: string; src: string; at: number; frames: number; mouth: number[] }> };

/** Every spoken line, each on its frame. */
export const Voice: React.FC<{ voice: VoiceFile; volume?: number }> = ({ voice, volume = 1 }) => (
  <>
    {Object.entries(voice.lines).map(([id, line]) => (
      <Sequence key={id} from={line.at} durationInFrames={line.frames + 3} layout="none">
        <Audio src={staticFile(line.src)} volume={volume} />
      </Sequence>
    ))}
  </>
);

/** The mouth of `who` on a frame of the film: 0 closed, 1 open, 2 wide. Closed while somebody else talks. */
export const mouthOf = (voice: VoiceFile, who: string, frame: number): number => {
  const line = Object.values(voice.lines).find((l) => l.who === who && frame >= l.at && frame < l.at + l.frames);
  return line ? (line.mouth[frame - line.at] ?? 0) : 0;
};

/** The music: `volume` in the gaps, `under` while somebody talks, faded out over the last `fadeOut` frames. */
export const Bed: React.FC<{ src: string; voice?: VoiceFile; startFrom?: number; volume?: number; under?: number; fadeOut?: number }> = ({
  src, voice, startFrom = 0, volume = 0.2, under = 0.05, fadeOut = 36,
}) => {
  const { fps, durationInFrames: end } = useVideoConfig();
  const talk = Object.values(voice?.lines ?? {}).map((l) => [l.at, l.at + l.frames]);
  const clip = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;
  return (
    <Audio
      src={staticFile(src)}
      startFrom={Math.round(startFrom * fps)}
      volume={(f) => {
        const low = Math.max(0, ...talk.map(([a, b]) => interpolate(f, [a - 9, a, b, b + 9], [0, 1, 1, 0], clip)));
        return mix(low, volume, under) * interpolate(f, [0, 4, end - fadeOut, end - 1], [0, 1, 1, 0], clip);
      }}
    />
  );
};

// ------------------------------------------------------------------------------------------------ life

const GAPS = [2.4, 3.6, 3.0, 4.2, 3.3, 3.9, 2.8, 4.4]; // seconds between two blinks: never even

/** How far the eyes are shut by a blink: 0 open, 1 shut. Another `seed` for each character. */
export const blink = (frame: number, seed = 0, fps = 30): number => {
  let start = 0.5 + 1.6 * rand(seed + 3);
  for (let i = seed; start * fps <= frame; i++) {
    const p = (frame - start * fps) / (0.2 * fps);
    if (p < 1) return Math.sin(Math.PI * p);
    start += GAPS[i % GAPS.length];
  }
  return 0;
};

/** Small life for a body that waits. Each part has its own period, so nothing swings in step. Turn the body about its feet. */
export const idle = (frame: number, seed = 0, fps = 30) => {
  const wave = (period: number, phase: number) => Math.sin((frame / fps / period) * 2 * Math.PI + phase + seed * 1.7);
  return { breath: 1 + 0.008 * wave(3.1, 0), sway: 0.8 * wave(4.3, 1.1), bob: 4 * wave(2.3, 0.4), tilt: 1.4 * wave(3.7, 2) };
};

/** Two bones from a shoulder to a hand: where the elbow is, and where the hand gets to. `bend` 1 or -1 picks the side. */
export const reach = (from: [number, number], to: [number, number], upper: number, lower: number, bend: 1 | -1 = 1) => {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.hypot(dx, dy) || 1;
  const d = Math.min(upper + lower - 0.01, Math.max(Math.abs(upper - lower) + 0.01, far));
  const a = Math.atan2(dy, dx) + bend * Math.acos((upper * upper + d * d - lower * lower) / (2 * upper * d));
  const elbow: [number, number] = [from[0] + Math.cos(a) * upper, from[1] + Math.sin(a) * upper];
  const hand: [number, number] = [from[0] + (dx / far) * d, from[1] + (dy / far) * d];
  return { elbow, hand };
};

/** An arm or a leg inside an <svg>. It bends at the joint and never comes off. */
export const Limb: React.FC<{ from: [number, number]; to: [number, number]; upper: number; lower: number; bend?: 1 | -1; width: number; color: string }> = ({
  from, to, upper, lower, bend, width, color,
}) => {
  const { elbow, hand } = reach(from, to, upper, lower, bend);
  return <path d={`M${from} Q${elbow} ${hand}`} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" />;
};

// ------------------------------------------------------------------------------------------------ face

/** lid 0 open to 1 shut; brow -1 worried to 1 cross; lift: brows up in px; smile -1 to 1; eyes: size of the eyes. */
export type Mood = { lid: number; brow: number; lift: number; smile: number; eyes: number };

export const moods = {
  calm: { lid: 0.12, brow: 0, lift: 0, smile: 0.4, eyes: 1 },
  sad: { lid: 0.36, brow: -0.9, lift: 6, smile: -0.7, eyes: 1 },
  worried: { lid: 0, brow: -0.8, lift: 16, smile: -0.35, eyes: 1.08 },
  happy: { lid: 0, brow: -0.15, lift: 18, smile: 1, eyes: 1.04 },
  surprised: { lid: 0, brow: 0, lift: 30, smile: 0.1, eyes: 1.2 },
  deadpan: { lid: 0.5, brow: 0.05, lift: -4, smile: -0.05, eyes: 1 },
} satisfies Record<string, Mood>;

/** From one mood to another: drive `p` with a curve, over 6 to 10 frames. */
export const feel = (p: number, a: Mood, b: Mood): Mood => ({
  lid: mix(p, a.lid, b.lid), brow: mix(p, a.brow, b.brow), lift: mix(p, a.lift, b.lift), smile: mix(p, a.smile, b.smile), eyes: mix(p, a.eyes, b.eyes),
});

/** A face inside an <svg>, about 260 wide at `s` 1. A closed lid leaves nothing of the eye, so the face fits on any colour. */
export const Face: React.FC<{
  x?: number; y?: number; s?: number; mood: Mood; mouth?: number; look?: [number, number]; shut?: number; ink: string; gap?: number; cheek?: string;
}> = ({ x = 0, y = 0, s = 1, mood, mouth = 0, look = [0, 0], shut = 0, ink, gap = 74, cheek }) => {
  const id = useId();
  const lid = Math.max(mood.lid, shut);
  const [rx, ry] = [44 * mood.eyes, 52 * mood.eyes];
  const curve = mood.smile * 30;
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      {[-1, 1].map((side) => (
        <g key={side} transform={`translate(${side * gap} 0)`}>
          <clipPath id={`${id}${side}`}>
            <ellipse rx={rx} ry={ry} />
          </clipPath>
          <clipPath id={`${id}${side}below`}>
            <rect x={-80} y={(lid * 2 - 1) * ry} width={160} height={3 * ry} transform={`rotate(${-side * mood.brow * 14})`} />
          </clipPath>
          {cheek && <ellipse cx={side * 34} cy={74} rx={30} ry={18} fill={cheek} opacity={0.55} />}
          {lid < 0.98 && (
            <g clipPath={`url(#${id}${side}below)`}>
              <g clipPath={`url(#${id}${side})`}>
                <ellipse rx={rx} ry={ry} fill="#fff" />
                <circle cx={look[0] * 18} cy={look[1] * 20 + 4} r={25} fill={ink} />
                <circle cx={look[0] * 18 - 8} cy={look[1] * 20 - 6} r={8} fill="#fff" />
              </g>
            </g>
          )}
          {lid > 0.05 && lid < 0.98 && (
            <g clipPath={`url(#${id}${side})`}>
              <path d={`M-80 ${(lid * 2 - 1) * ry} h160`} stroke={ink} strokeWidth={8} transform={`rotate(${-side * mood.brow * 14})`} />
            </g>
          )}
          {lid >= 0.98 && <path d={`M${-rx} 4 Q0 26 ${rx} 4`} fill="none" stroke={ink} strokeWidth={8} strokeLinecap="round" />}
          <path d={`M-34 0 Q0 -14 34 0`} fill="none" stroke={ink} strokeWidth={12} strokeLinecap="round" transform={`translate(0 ${-ry - 22 - mood.lift}) rotate(${-side * mood.brow * 20})`} />
        </g>
      ))}
      {mouth === 0 ? (
        <path d={`M-40 ${86 - curve / 2} Q0 ${86 + curve} 40 ${86 - curve / 2}`} fill="none" stroke={ink} strokeWidth={11} strokeLinecap="round" />
      ) : (
        <path
          d={mouth === 1 ? `M-28 ${82 - curve / 4} Q0 ${74 + curve / 4} 28 ${82 - curve / 4} Q22 104 0 106 Q-22 104 -28 ${82 - curve / 4}Z` : `M-38 ${76 - curve / 4} Q0 ${66 + curve / 4} 38 ${76 - curve / 4} Q34 128 0 130 Q-34 128 -38 ${76 - curve / 4}Z`}
          fill={ink} stroke={ink} strokeWidth={8} strokeLinejoin="round"
        />
      )}
    </g>
  );
};
