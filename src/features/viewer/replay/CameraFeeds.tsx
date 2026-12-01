/**
 * WS-E. Camera feeds as a picture-in-picture window over the 3D view (shown while replaying).
 *  - Every camera in the manifest (front / left / right / top, plus back on older rigs) plays; the
 *    standard four without video show "Camera offline".
 *  - Each plays the best rendition the browser can decode (4K HEVC → 4K H.264 → 1080p → 720p); a
 *    decode error falls through to the next; "Auto" steps down if frames drop.
 *  - "All" stacks Top over Front, with Left | Right side by side underneath (a tall panel; Auto quality
 *    is capped at 1080p there, 4 decoders).
 *  - Sizes S / M / L, drag the header to snap to a corner, expand to fill the viewer.
 * The front <video> stays mounted during replay (even if hidden) because it is the replay's master
 * clock (see replayClock.ts); the other cameras follow it (useFollowerVideo) and are only mounted
 * while on screen.
 */
import {GripHorizontal, Maximize2, Minimize2, Rows3, VideoOff, X} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import {cn} from '@/lib/cn';
import type {CameraPosition, PlotManifest, Trajectory} from '@/types';
import {usePlotData} from '../PlotDataContext';
import {useViewerStore} from '../store';
import {CameraFrameOverlay} from './CameraFrameOverlay';
import {useVideoOffset} from './ReplayTimeline';
import {registerFrontVideo, toVideoTime, useFollowerVideo} from './replayClock';
import {type PipCorner, type PipSize, type PipView, useReplayUi, type VideoQuality} from './replayUi';
import {pickSource, type Source, sourcesFor, stepDown} from './videoSources';

interface CameraDef {
  id: CameraPosition;
  label: string;
  short: string;
}
/** The rig's standard cameras, always listed (offline when the plot has no video for them). */
const STANDARD: CameraDef[] = [
  {id: 'front', label: 'Front', short: 'F'},
  {id: 'left', label: 'Left', short: 'L'},
  {id: 'right', label: 'Right', short: 'R'},
  {id: 'top', label: 'Top', short: 'T'},
];
/** Only listed when the plot has video for it (older rigs). */
const BACK: CameraDef = {id: 'back', label: 'Back', short: 'B'};
const ALL_CAMERAS = [...STANDARD, BACK];

const hasVideo = (m: PlotManifest, c: CameraPosition) => !!(m.files.videoRenditions?.[c]?.length || m.files.video?.[c]);
const camerasFor = (m: PlotManifest) => (hasVideo(m, 'back') ? ALL_CAMERAS : STANDARD);
const labelOf = (c: CameraPosition) => ALL_CAMERAS.find((d) => d.id === c)?.label ?? c;

const ALL_AUTO_CAP = 1080;
/**
 * "All" layout, as % of a 32:45 panel (16:9 tiles): Top (full width, 40 % high), Front under it, then
 * Left | Right side by side (each half width, 20 % high). Back is not part of it.
 */
const ALL_SLOT: Partial<Record<CameraPosition, string>> = {
  top: 'left-0 top-0 h-[40%] w-full',
  front: 'left-0 top-[40%] h-[40%] w-full',
  left: 'left-0 top-[80%] h-[20%] w-1/2',
  right: 'left-1/2 top-[80%] h-[20%] w-1/2',
};
/** Tall "All" panel hugs the left or right edge of the viewer, following the PiP corner. */
const ALL_SIDE: Record<PipCorner, string> = {tl: 'left-16', bl: 'left-16', tr: 'right-3', br: 'right-3'};

const NEXT_SIZE: Record<PipSize, PipSize> = {s: 'm', m: 'l', l: 's'};
const WIDTH: Record<PipSize, string> = {s: 'w-72', m: 'w-[30rem]', l: 'w-[44rem]'};
const CORNER: Record<PipCorner, string> = {
  tl: 'top-3 left-16',
  tr: 'top-3 right-3',
  bl: 'bottom-20 left-60',
  br: 'bottom-20 right-3',
};
const QUALITIES: {id: VideoQuality; label: string}[] = [
  {id: 'auto', label: 'Auto'},
  {id: 2160, label: '4K'},
  {id: 1080, label: '1080p'},
  {id: 720, label: '720p'},
];

export function CameraFeeds() {
  const {trajectory} = usePlotData();
  const enabled = useViewerStore((s) => s.playback.enabled);
  if (!enabled || !trajectory) return null;
  return (
    <>
      <CameraFrameOverlay />
      <Pip trajectory={trajectory} />
    </>
  );
}

function Pip({trajectory}: {trajectory: Trajectory}) {
  const {plotDir, manifest} = usePlotData();
  const ui = useReplayUi();
  const firstPerson = useViewerStore((s) => s.cameraMode === 'follow');
  const offset = useVideoOffset(trajectory);
  const cameras = camerasFor(manifest);
  const liveInAll = cameras.filter((c) => ALL_SLOT[c.id] && hasVideo(manifest, c.id)).length;
  // 'all' with fewer than two live cameras (e.g. after switching plots) falls back to front.
  let view: PipView = ui.pipCamera;
  if (view === 'all' && liveInAll < 2) view = 'front';
  else if (view !== 'all' && !cameras.some((c) => c.id === view)) view = 'front';
  const all = view === 'all';
  const size: PipSize = firstPerson ? ui.pipSize : 's';
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{dx: number; dy: number} | null>(null);

  const startDrag = (e: React.PointerEvent) => {
    if (ui.pipExpanded || (e.target as HTMLElement).closest('button, select')) return;
    const el = box.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const move = (ev: PointerEvent) => setDrag({dx: ev.clientX - x0, dy: ev.clientY - y0});
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const pr = parent.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      const corner =
        `${cy < pr.top + pr.height / 2 ? 't' : 'b'}${cx < pr.left + pr.width / 2 ? 'l' : 'r'}` as PipCorner;
      setDrag(null);
      ui.setPip({pipCorner: corner});
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const hidden = !ui.pipVisible;
  const narrow = size === 's' && !ui.pipExpanded && !all;
  let placement: string | string[] = [WIDTH[size], CORNER[ui.pipCorner]];
  if (ui.pipExpanded) placement = 'inset-x-16 top-3 bottom-20';
  else if (all) placement = ['top-3 bottom-20', ALL_SIDE[ui.pipCorner]];
  return (
    <div
      ref={box}
      className={cn(
        'absolute z-20 overflow-hidden rounded-xl border border-white/10 bg-black shadow-2xl transition-[width] duration-200',
        placement,
        hidden && 'pointer-events-none invisible',
      )}
      style={drag ? {transform: `translate(${drag.dx}px, ${drag.dy}px)`, transition: 'none'} : undefined}
    >
      <div
        onPointerDown={startDrag}
        className={cn(
          'flex h-8 items-center gap-1 bg-black/80 px-2 text-[11px] text-white/80 select-none',
          !ui.pipExpanded && 'cursor-grab active:cursor-grabbing',
        )}
      >
        {!ui.pipExpanded && <GripHorizontal size={13} className="text-white/40" />}
        <div className="flex gap-0.5">
          {cameras.map((c) => {
            const live = hasVideo(manifest, c.id);
            return (
              <button
                key={c.id}
                type="button"
                title={`${c.label} camera${live ? '' : ' (offline)'}`}
                onClick={() => ui.setPip({pipCamera: c.id})}
                className={cn(
                  'flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5',
                  view === c.id ? 'bg-white/15 text-white' : 'hover:text-white',
                )}
              >
                <span className={cn('h-1.5 w-1.5 rounded-full', live ? 'bg-[#e3412b]' : 'bg-white/30')} />
                {narrow ? c.short : c.label}
              </button>
            );
          })}
          {liveInAll > 1 && (
            <button
              type="button"
              title="All cameras"
              onClick={() => ui.setPip({pipCamera: 'all'})}
              className={cn(
                'flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5',
                ui.pipCamera === 'all' ? 'bg-white/15 text-white' : 'hover:text-white',
              )}
            >
              <Rows3 size={11} />
              {!narrow && 'All'}
            </button>
          )}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <select
            aria-label="Video quality"
            value={String(ui.quality)}
            onChange={(e) =>
              ui.setQuality(e.target.value === 'auto' ? 'auto' : (Number(e.target.value) as VideoQuality))
            }
            className="cursor-pointer rounded bg-white/10 px-1 py-0.5 text-[11px] text-white outline-none"
          >
            {QUALITIES.map((q) => (
              <option key={q.id} value={String(q.id)} className="text-black">
                {q.label}
              </option>
            ))}
          </select>
          {firstPerson && !ui.pipExpanded && !all && (
            <button
              type="button"
              title="Window size"
              onClick={() => ui.setPip({pipSize: NEXT_SIZE[ui.pipSize]})}
              className="fd-mono w-6 cursor-pointer rounded px-1 py-0.5 uppercase hover:bg-white/15"
            >
              {ui.pipSize}
            </button>
          )}
          <button
            type="button"
            title={ui.pipExpanded ? 'Back to picture-in-picture' : 'Expand video'}
            onClick={() => ui.setPip({pipExpanded: !ui.pipExpanded})}
            className="cursor-pointer rounded p-1 hover:bg-white/15"
          >
            {ui.pipExpanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
          <button
            type="button"
            title="Hide camera"
            onClick={() => ui.setPip({pipVisible: false, pipExpanded: false})}
            className="cursor-pointer rounded p-1 hover:bg-white/15"
          >
            <X size={13} />
          </button>
        </div>
      </div>
      <div className={cn('relative bg-black', bodyClass(all, ui.pipExpanded))}>
        {cameras.map((c) => {
          const shown = all ? !!ALL_SLOT[c.id] : view === c.id;
          const live = hasVideo(manifest, c.id);
          // Front is always mounted (master clock); others only while visible.
          if (!shown && !(c.id === 'front' && live)) return null;
          return (
            <div
              key={c.id}
              className={cn(
                'absolute overflow-hidden',
                all && shown ? ['border border-black', ALL_SLOT[c.id]] : 'inset-0',
                !shown && 'invisible',
              )}
            >
              {live ? (
                <CameraVideo
                  camera={c.id}
                  plotDir={plotDir}
                  offset={offset}
                  master={c.id === 'front'}
                  visible={shown}
                  qualityCap={all ? ALL_AUTO_CAP : null}
                  compact={all}
                />
              ) : (
                <Offline label={`${c.label} camera offline`} compact={all} />
              )}
              {all && shown && (
                <span className="pointer-events-none absolute top-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white/90">
                  {c.label}
                </span>
              )}
            </div>
          );
        })}
        <CaptureClock captureDate={manifest.captureDate} />
      </div>
    </div>
  );
}

/** Video area: 16:9 for one camera; a 32:45 column for "All" (fits the panel height, centred when expanded). */
function bodyClass(all: boolean, expanded: boolean) {
  if (all) return 'mx-auto aspect-[32/45] h-[calc(100%-2rem)] max-w-full';
  return expanded ? 'h-[calc(100%-2rem)]' : 'aspect-video';
}

interface CameraVideoProps {
  camera: CameraPosition;
  plotDir: string;
  offset: number;
  /** Front camera: registers as the replay's master clock. Others follow it. */
  master: boolean;
  /** On screen. A hidden <video> drops frames by design, so auto quality only judges visible ones. */
  visible: boolean;
  /** Upper bound for 'Auto' quality (grid view), null = none. */
  qualityCap: number | null;
  compact: boolean;
}

function CameraVideo({camera, plotDir, offset, master, visible, qualityCap, compact}: CameraVideoProps) {
  const {manifest} = usePlotData();
  const quality = useReplayUi((s) => s.quality);
  const setActiveRendition = useReplayUi((s) => s.setActiveRendition);
  const sources = useMemo(() => sourcesFor(plotDir, manifest, camera), [plotDir, manifest, camera]);
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [autoCap, setAutoCap] = useState<number | null>(null);
  const el = useRef<HTMLVideoElement | null>(null);

  const usableSources = useMemo(() => {
    if (quality !== 'auto') return sources;
    const cap = Math.min(autoCap ?? Number.POSITIVE_INFINITY, qualityCap ?? Number.POSITIVE_INFINITY);
    const capped = sources.filter((s) => s.height === 0 || s.height <= cap);
    return capped.length ? capped : sources;
  }, [sources, quality, autoCap, qualityCap]);
  const source: Source | null = pickSource(usableSources, quality, failed);

  useEffect(() => {
    if (master) setActiveRendition(source?.label ?? null);
  }, [master, source, setActiveRendition]);
  useEffect(() => (master ? () => registerFrontVideo(null) : undefined), [master]);
  // Followers track the master clock; the master is driven by useReplayClock.
  useFollowerVideo(el, offset, !master);

  // Auto quality: if more than a quarter of frames are dropped over a few seconds, step down once.
  useEffect(() => {
    if (quality !== 'auto' || !source || !visible) return;
    let prev = {dropped: 0, total: 0};
    const id = window.setInterval(() => {
      const v = el.current;
      if (!v || v.paused || !v.getVideoPlaybackQuality) return;
      const q = v.getVideoPlaybackQuality();
      const total = q.totalVideoFrames - prev.total;
      const dropped = q.droppedVideoFrames - prev.dropped;
      prev = {dropped: q.droppedVideoFrames, total: q.totalVideoFrames};
      if (total >= 20 && dropped / total > 0.25) {
        const lower = stepDown(sources, source, failed);
        if (lower) setAutoCap(lower.height);
      }
    }, 3000);
    return () => window.clearInterval(id);
  }, [quality, source, sources, failed, visible]);

  const label = labelOf(camera);
  if (!sources.length) return <Offline label={`No ${label.toLowerCase()} video in this export`} compact={compact} />;
  if (!source)
    return <Offline label={`This browser can't decode the ${label.toLowerCase()} video`} compact={compact} />;

  return (
    <>
      <video
        key={source.url}
        ref={(v) => {
          el.current = v;
          if (master) registerFrontVideo(v);
        }}
        src={source.url}
        muted
        playsInline
        preload="auto"
        className="absolute inset-0 h-full w-full object-contain"
        onLoadedMetadata={(e) => {
          const t = useViewerStore.getState().playback.t;
          const vt = toVideoTime(t, offset);
          if (vt >= 0 && vt < e.currentTarget.duration) e.currentTarget.currentTime = vt;
        }}
        onError={() => setFailed((f) => new Set(f).add(source.url))}
      />
      <span
        className={cn(
          'pointer-events-none absolute rounded bg-black/60 px-1.5 py-0.5 font-medium text-white/90',
          compact ? 'right-1 bottom-1 text-[9px]' : 'bottom-1.5 left-1.5 text-[10px]',
        )}
      >
        {source.label}
      </span>
    </>
  );
}

/** Wall-clock time of the capture at the current replay position, like a camera OSD. */
function CaptureClock({captureDate}: {captureDate: string}) {
  const t = useViewerStore((s) => Math.floor(s.playback.t));
  const start = Date.parse(captureDate);
  if (!Number.isFinite(start)) return null;
  const d = new Date(start + t * 1000);
  return (
    <span className="fd-mono pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white/90">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#e3412b]" />
      {d.toLocaleTimeString('en-GB', {hour12: false})}
    </span>
  );
}

function Offline({label, compact = false}: {label: string; compact?: boolean}) {
  return (
    <div
      className={cn(
        'absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[repeating-linear-gradient(135deg,#111_0_12px,#161616_12px_24px)] text-center text-white/50',
        compact ? 'px-2 text-[10px]' : 'text-xs',
      )}
    >
      <VideoOff size={compact ? 16 : 20} />
      {label}
    </div>
  );
}
