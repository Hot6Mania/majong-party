import { describe, expect, it } from 'vitest';
import { base64ToFloat32, float32ToBase64 } from '../src/ai/backends/nativeOnnxBackend.ts';
import { resolveDesktopExternalUrl } from '../src/native/desktopBridge.ts';
import { pathForRoute, resolveRouteFromPath } from '../src/ui/router.ts';
import {
  buildPrioritizedUpdateNotes,
  cleanReleaseNoteLines,
  compareSemver,
  normalizeVersionString,
} from '../src/native/updateNotes.ts';

describe('native updateNotes prioritization (paipu-review spec)', () => {
  it('normalizes platform tag prefixes and compares semver cleanly', () => {
    expect(normalizeVersionString('win-v1.2.3')).toBe('1.2.3');
    expect(normalizeVersionString('v2.0.1')).toBe('2.0.1');
    expect(compareSemver('win-v1.2.10', 'win-v1.2.9')).toBeGreaterThan(0);
    expect(compareSemver('1.1.0', '1.0.99')).toBeGreaterThan(0);
    expect(compareSemver('1.0.0', 'v1.0.0')).toBe(0);
  });

  it('strips GitHub auto-generated Full Changelog & What\'s Changed headers', () => {
    const cleaned = cleanReleaseNoteLines(`
## What's Changed
- 네이티브 ONNX 고속 추론 추가
* 자동 업데이트 적용
**Full Changelog**: https://github.com/Hot6Mania/majong-party/compare/v1.0.0...v1.0.1
    `);
    expect(cleaned).toEqual(['네이티브 ONNX 고속 추론 추가', '자동 업데이트 적용']);
  });

  it('prioritizes major > minor > patch across multi-version jumps', () => {
    const items = buildPrioritizedUpdateNotes({
      currentVersion: '1.0.0',
      latestVersion: '1.1.2',
      releases: [
        { version: '1.0.1', notes: '- 버그 수정' },
        { version: '1.1.0', notes: '- 네이티브 ONNX 가속 도입' },
        { version: '1.1.1', notes: '- UI 다듬기' },
        { version: '1.1.2', notes: '- 패보 시점 전환 개선' },
      ],
    });
    expect(items.map((x) => [x.version, x.tier, x.isLatest])).toEqual([
      ['1.1.0', 'minor', false],
      ['1.1.2', 'patch', true],
      ['1.1.1', 'patch', false],
      ['1.0.1', 'patch', false],
    ]);
  });
});

describe('native tensor wire encoding & desktop external URL guard', () => {
  it('round-trips Float32Array via little-endian base64 losslessly', () => {
    const src = new Float32Array([0, -1.5, 3.1415927, 1e-6, -1e9, 42.25]);
    const b64 = float32ToBase64(src);
    const dst = base64ToFloat32(b64);
    expect(dst.length).toBe(src.length);
    for (let i = 0; i < src.length; i++) {
      expect(dst[i]).toBeCloseTo(src[i], 6);
    }
  });

  it('opens only external http/https URLs and blocks same-origin / javascript schemes', () => {
    expect(resolveDesktopExternalUrl('https://github.com/Hot6Mania/majong-party', 'http://tauri.localhost/')).toBe(
      'https://github.com/Hot6Mania/majong-party',
    );
    expect(resolveDesktopExternalUrl('/models', 'http://tauri.localhost/')).toBeNull();
    expect(resolveDesktopExternalUrl('#top', 'http://tauri.localhost/')).toBeNull();
    expect(resolveDesktopExternalUrl('javascript:alert(1)', 'http://tauri.localhost/')).toBeNull();
  });
});

describe('clean per-tab SPA URL routing (paipu-review style)', () => {
  it('resolves each tab path and deep-link paipu matchId cleanly', () => {
    expect(resolveRouteFromPath('/')).toEqual({ tab: 'online', isExplicitPath: false });
    expect(resolveRouteFromPath('/online')).toEqual({ tab: 'online', isExplicitPath: true });
    expect(resolveRouteFromPath('/play')).toEqual({ tab: 'play', isExplicitPath: true });
    expect(resolveRouteFromPath('/models/')).toEqual({ tab: 'models', isExplicitPath: true });
    expect(resolveRouteFromPath('/history')).toEqual({ tab: 'history', isExplicitPath: true });
    expect(resolveRouteFromPath('/yaku')).toEqual({ tab: 'play', openYakuModal: true, isExplicitPath: true });
    expect(resolveRouteFromPath('/studio')).toEqual({ tab: 'studio', isExplicitPath: true });
    expect(resolveRouteFromPath('/paipu/1700000000')).toEqual({
      tab: 'paipu',
      matchId: '1700000000',
      isExplicitPath: true,
    });
    expect(resolveRouteFromPath('/', '?tab=models')).toEqual({ tab: 'models', isExplicitPath: true });
  });

  it('builds canonical tab paths cleanly', () => {
    expect(pathForRoute('play')).toBe('/play');
    expect(pathForRoute('studio')).toBe('/studio');
    expect(pathForRoute('models')).toBe('/models');
    expect(pathForRoute('history')).toBe('/history');
    expect(pathForRoute('paipu', '12345')).toBe('/paipu/12345');
  });
});
