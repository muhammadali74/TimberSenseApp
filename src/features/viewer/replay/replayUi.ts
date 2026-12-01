/**
 * WS-E local UI state (not part of the shared viewer store contract): calibration of the
 * first-person camera against the front video, video quality, and the picture-in-picture window.
 * Calibration is remembered per plot in localStorage (best effort).
 */
import {create} from 'zustand';
import type {CameraPosition} from '@/types';

export interface Calibration {
  /** Added on top of trajectory.videoOffsetS: video t = traj t + videoOffsetS + timeOffsetS */
  timeOffsetS: number;
  /** −90…+90°, positive = view turned right. */
  headingOffsetDeg: number;
  pitchDeg: number;
  /** Horizontal / vertical FOV overrides in degrees; null = use the plot's camera.json. */
  hfovDeg: number | null;
  vfovDeg: number | null;
  heightOffsetM: number;
}

export const DEFAULT_CALIBRATION: Calibration = {
  timeOffsetS: 0,
  headingOffsetDeg: 0,
  pitchDeg: -6,
  hfovDeg: null,
  vfovDeg: null,
  heightOffsetM: 0,
};

/** First-person heading offset range (degrees). */
export const HEADING_LIMIT_DEG = 90;

export type VideoQuality = 'auto' | 2160 | 1080 | 720;
export type PipSize = 's' | 'm' | 'l';
export type PipCorner = 'tl' | 'tr' | 'bl' | 'br';
/** One camera, or 'all' = 2×2 grid of every camera. */
export type PipView = CameraPosition | 'all';

interface ReplayUiState {
  plotId: string | null;
  calibration: Calibration;
  quality: VideoQuality;
  pipVisible: boolean;
  pipSize: PipSize;
  pipCorner: PipCorner;
  pipExpanded: boolean;
  pipCamera: PipView;
  /** Free-look offset added to the walking direction (radians); eases back to 0 while playing. */
  look: {yaw: number; pitch: number};
  /** Outline of the video's frame over the first-person 3D view. */
  showFrame: boolean;
  /** Bird's-eye path overview: top-down orbit view with the capture path drawn over the cloud. */
  pathView: boolean;
  /** Set by CameraFeeds: what the front (master) video is actually playing, for display. */
  activeRendition: string | null;

  loadForPlot: (plotId: string) => void;
  setCalibration: (patch: Partial<Calibration>) => void;
  resetCalibration: () => void;
  setQuality: (q: VideoQuality) => void;
  setPip: (
    patch: Partial<Pick<ReplayUiState, 'pipVisible' | 'pipSize' | 'pipCorner' | 'pipExpanded' | 'pipCamera'>>,
  ) => void;
  setActiveRendition: (label: string | null) => void;
  setShowFrame: (v: boolean) => void;
  setPathView: (v: boolean) => void;
}

// v2: FOV comes from camera.json — calibrations saved before that (single 95° hfov) are ignored.
// v3: heading sign flipped (positive = right); v2 entries are migrated by negating the heading.
const key = (plotId: string) => `timbersense.replay.calibration.v3.${plotId}`;
const keyV2 = (plotId: string) => `timbersense.replay.calibration.v2.${plotId}`;

function readCalibration(plotId: string): Calibration {
  try {
    const raw = localStorage.getItem(key(plotId));
    if (raw) return {...DEFAULT_CALIBRATION, ...(JSON.parse(raw) as Partial<Calibration>)};
    const old = localStorage.getItem(keyV2(plotId));
    if (old) {
      const c = {...DEFAULT_CALIBRATION, ...(JSON.parse(old) as Partial<Calibration>)};
      return {...c, headingOffsetDeg: -c.headingOffsetDeg};
    }
  } catch {
    /* storage unavailable — use defaults */
  }
  return {...DEFAULT_CALIBRATION};
}

function writeCalibration(plotId: string | null, c: Calibration) {
  if (!plotId) return;
  try {
    localStorage.setItem(key(plotId), JSON.stringify(c));
  } catch {
    /* ignore */
  }
}

export const useReplayUi = create<ReplayUiState>()((set, get) => ({
  plotId: null,
  calibration: {...DEFAULT_CALIBRATION},
  quality: 'auto',
  pipVisible: true,
  pipSize: 'm',
  pipCorner: 'br',
  pipExpanded: false,
  pipCamera: 'front',
  look: {yaw: 0, pitch: 0},
  activeRendition: null,
  showFrame: true,
  pathView: false,

  loadForPlot: (plotId) => set({plotId, calibration: readCalibration(plotId), look: {yaw: 0, pitch: 0}}),
  setCalibration: (patch) => {
    const calibration = {...get().calibration, ...patch};
    writeCalibration(get().plotId, calibration);
    set({calibration});
  },
  resetCalibration: () => {
    writeCalibration(get().plotId, DEFAULT_CALIBRATION);
    set({calibration: {...DEFAULT_CALIBRATION}});
  },
  setQuality: (quality) => set({quality}),
  setPip: (patch) => set(patch),
  setActiveRendition: (activeRendition) => set({activeRendition}),
  setShowFrame: (showFrame) => set({showFrame}),
  setPathView: (pathView) => set({pathView}),
}));

/**
 * Rotate the first-person heading by `deltaDeg`, clamped to ±HEADING_LIMIT_DEG. Positive turns the view
 * right (clockwise from above).
 */
export function nudgeHeading(deltaDeg: number) {
  const {calibration, setCalibration} = useReplayUi.getState();
  const next = Math.max(-HEADING_LIMIT_DEG, Math.min(HEADING_LIMIT_DEG, calibration.headingOffsetDeg + deltaDeg));
  setCalibration({headingOffsetDeg: next});
}
