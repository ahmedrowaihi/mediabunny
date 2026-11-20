/* eslint-disable @stylistic/max-len */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import type { Mpd, MpdAdaptationSet, MpdRepresentation } from '../../src/dash/dash-mpd-parser.js';
import {
	mpd as mpdFactory,
	mpdAdaptationSet,
	mpdPeriod,
	mpdRepresentation,
	mpdSegmentTemplate,
} from '../../src/dash/dash-mpd-factories.js';
import { FAIRPLAY_SYSTEM_ID, PLAYREADY_SYSTEM_ID, WIDEVINE_SYSTEM_ID } from '../../src/crypto/pssh.js';
import {
	capResolution,
	drm,
	drmAdaptationSet,
	dropByColorRange,
	dropCodecs,
	dropSubtitles,
	filterBitrate,
	filterChannels,
	filterFramerate,
	filterRenditions,
	keepCodecs,
	mapSegmentUrls,
	rebaseManifest,
	toSegmentTemplate,
} from '../../src/manifest-transforms.js';
import type { SegmentTemplate } from '../../src/dash/dash-mpd-parser.js';
import type { Manifest } from '../../src/manifest.js';
import { parseManifest, pipeManifest, serializeManifest } from '../../src/manifest.js';
import { assert, hexStringToBytes } from '../../src/misc.js';

/** Minimal v0 `pssh` box: header + systemId + dataSize + data (data = the PlayReady Object for PR). */
const psshBox = (systemUuid: string, data: Uint8Array): Uint8Array => {
	const systemId = hexStringToBytes(systemUuid.replace(/-/g, ''));
	const box = new Uint8Array(32 + data.length);
	const view = new DataView(box.buffer);
	view.setUint32(0, box.length);
	box.set([0x70, 0x73, 0x73, 0x68], 4); // 'pssh', version+flags = 0
	box.set(systemId, 12);
	view.setUint32(28, data.length);
	box.set(data, 32);
	return box;
};

const rep = (id: string, codecs: string | null, over: Partial<MpdRepresentation> = {}): MpdRepresentation => ({
	// Spread the factory so a new AST field needs no mirror here
	...mpdRepresentation({ id, bandwidth: 1_000_000, ...(codecs === null ? {} : { codecs }) }),
	...over,
});

const set = (over: Partial<MpdAdaptationSet>): MpdAdaptationSet => ({
	...mpdAdaptationSet({ contentType: 'video', representations: [] }),
	...over,
});

const dashManifest = (sets: MpdAdaptationSet[], mpdBaseURLs: string[] = []): Manifest => {
	const baseURLs = mpdBaseURLs.map(value => ({ value, serviceLocation: null }));
	const mpd: Mpd = { ...mpdFactory({ type: 'static', periods: [mpdPeriod({ id: 'p0', adaptationSets: sets })] }), baseURLs };
	return { format: 'dash', mpd };
};

const HLS_MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subs/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=6000000,CODECS="hvc1.1.6.L93.B0,mp4a.40.2",SUBTITLES="subs"
hevc/1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS="avc1.640028,mp4a.40.2",SUBTITLES="subs"
avc/1080.m3u8
`;

const HLS_MEDIA = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:6
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key-id",KEYFORMAT="com.apple.streamingkeydelivery"
#EXT-X-MAP:URI="init.mp4"
#EXTINF:6.000,
seg-0.m4s
#EXT-X-ENDLIST
`;

describe('manifest transforms', () => {
	describe('dropCodecs', () => {
		test('DASH: drops matching representations and prunes empty sets', () => {
			const manifest = dashManifest([
				set({ representations: [rep('v-hevc', 'hev1.1.6'), rep('v-avc', 'avc1.640028')] }),
				set({ id: 'hevc-only', representations: [rep('h0', 'hvc1.1.6')] }),
			]);
			const out = dropCodecs(['hev1', 'hvc1'])(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets).toHaveLength(1);
			expect(out.mpd.periods[0]!.adaptationSets[0]!.representations.map(r => r.id)).toEqual(['v-avc']);
		});

		test('DASH: representation inherits the set codec when its own is null', () => {
			// `r0` states no codec of its own, so only the set's `hev1.1.6` can condemn it
			const manifest = dashManifest([
				set({ id: 'inherits', codecs: 'hev1.1.6', representations: [rep('r0', null)] }),
				set({ id: 'keeps', representations: [rep('r1', 'avc1.640028')] }),
			]);
			const out = dropCodecs(['hev1'])(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets.map(s => s.id)).toEqual(['keeps']);
		});

		test('HLS master: drops matching variants', () => {
			const out = dropCodecs(['hev1', 'hvc1'])(parseManifest(HLS_MASTER));
			if (out.format !== 'hls' || out.playlist.kind !== 'master') {
				throw new Error('expected hls master');
			}
			expect(out.playlist.variants).toHaveLength(1);
			expect(out.playlist.variants[0]!.codecs).toContain('avc1');
		});
	});

	describe('dropSubtitles', () => {
		test('DASH: drops text AdaptationSets', () => {
			const manifest = dashManifest([
				set({ contentType: 'video', representations: [rep('v', 'avc1.640028')] }),
				set({ contentType: 'text', representations: [rep('t', 'wvtt')] }),
			]);
			const out = dropSubtitles()(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets.map(s => s.contentType)).toEqual(['video']);
		});

		test('HLS master: removes SUBTITLES renditions and clears variant group refs', () => {
			const out = dropSubtitles()(parseManifest(HLS_MASTER));
			if (out.format !== 'hls' || out.playlist.kind !== 'master') {
				throw new Error('expected hls master');
			}
			expect(out.playlist.media).toHaveLength(0);
			expect(out.playlist.variants.every(v => v.subtitlesGroup === null)).toBe(true);
			expect(serializeManifest(out)).not.toContain('SUBTITLES');
		});
	});

	describe('rebaseManifest', () => {
		test('DASH: injects a BaseURL when none exists', () => {
			const manifest = dashManifest([set({ representations: [rep('r', 'avc1.640028')] })]);
			const out = rebaseManifest('https://cdn.example.com/vod/')(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.baseURLs)
				.toEqual([{ value: 'https://cdn.example.com/vod/', serviceLocation: null }]);
		});

		test('DASH: resolves an existing relative BaseURL against base', () => {
			const manifest = dashManifest([set({ representations: [rep('r', 'avc1.640028')] })], ['media/']);
			const out = rebaseManifest('https://cdn.example.com/vod/')(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.baseURLs)
				.toEqual([{ value: 'https://cdn.example.com/vod/media/', serviceLocation: null }]);
		});

		test('HLS media: resolves segment and map URIs, leaves opaque key URI untouched', () => {
			const out = rebaseManifest('https://cdn.example.com/hls/v0/')(parseManifest(HLS_MEDIA));
			if (out.format !== 'hls' || out.playlist.kind !== 'media') {
				throw new Error('expected hls media');
			}
			const segment = out.playlist.segments[0]!;
			expect(segment.uri).toBe('https://cdn.example.com/hls/v0/seg-0.m4s');
			expect(segment.map!.uri).toBe('https://cdn.example.com/hls/v0/init.mp4');
			expect(segment.keys[0]!.uri).toBe('skd://key-id');
		});

		test('DASH: preserves the nested BaseURL chain (mpd → set → rep)', () => {
			const manifest = dashManifest(
				[set({ baseURLs: [{ value: 'set/', serviceLocation: null }], representations: [{ ...rep('r', 'avc1.640028'), baseURLs: [{ value: 'rep/', serviceLocation: null }] }] })],
				['root/'],
			);
			const out = rebaseManifest('https://origin.example/live/manifest.mpd')(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.baseURLs)
				.toEqual([{ value: 'https://origin.example/live/root/', serviceLocation: null }]);
			expect(out.mpd.periods[0]!.adaptationSets[0]!.baseURLs)
				.toEqual([{ value: 'https://origin.example/live/root/set/', serviceLocation: null }]);
			expect(out.mpd.periods[0]!.adaptationSets[0]!.representations[0]!.baseURLs)
				.toEqual([{ value: 'https://origin.example/live/root/set/rep/', serviceLocation: null }]);
		});

		test('DASH: an absolute ancestor BaseURL keeps children on its CDN', () => {
			const manifest = dashManifest(
				[set({ baseURLs: [{ value: 'https://abs.cdn/set/', serviceLocation: null }], representations: [{ ...rep('r', 'avc1.640028'), baseURLs: [{ value: 'rep/', serviceLocation: null }] }] })],
				['root/'],
			);
			const out = rebaseManifest('https://origin.example/live/manifest.mpd')(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets[0]!.representations[0]!.baseURLs)
				.toEqual([{ value: 'https://abs.cdn/set/rep/', serviceLocation: null }]);
		});
	});

	test('dropSubtitles: DASH drops a set marked only by Role=subtitle', () => {
		const manifest = dashManifest([
			set({ contentType: 'video', representations: [rep('v', 'avc1.640028')] }),
			set({
				contentType: null,
				roles: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'subtitle' }],
				representations: [rep('t', 'wvtt')],
			}),
		]);
		const out = dropSubtitles()(manifest);
		if (out.format !== 'dash') {
			throw new Error('expected dash');
		}
		expect(out.mpd.periods[0]!.adaptationSets).toHaveLength(1);
		expect(out.mpd.periods[0]!.adaptationSets[0]!.contentType).toBe('video');
	});

	test('pipeManifest composes transforms on an HLS master', () => {
		const out = pipeManifest(parseManifest(HLS_MASTER), [
			dropCodecs(['hev1', 'hvc1']),
			dropSubtitles(),
			rebaseManifest('https://cdn.example.com/hls/'),
		]);
		const text = serializeManifest(out);
		expect(text).not.toContain('hvc1');
		expect(text).not.toContain('SUBTITLES');
		expect(text).toContain('https://cdn.example.com/hls/avc/1080.m3u8');
	});

	describe('purity + structural sharing', () => {
		test('the input manifest is never mutated', () => {
			const manifest = dashManifest([set({ representations: [rep('v-hevc', 'hev1.1.6'), rep('v-avc', 'avc1.640028')] })]);
			const before = JSON.stringify(manifest);
			const out = dropCodecs(['hev1'])(manifest);
			expect(JSON.stringify(manifest)).toBe(before); // original untouched
			expect(out).not.toBe(manifest); // a new manifest was produced
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets[0]!.representations.map(r => r.id)).toEqual(['v-avc']);
		});

		test('untouched subtrees keep their reference (structural sharing)', () => {
			const audio = set({ id: 'a', contentType: 'audio', representations: [rep('a0', 'mp4a.40.2')] });
			const video = set({ id: 'v', representations: [rep('v-hevc', 'hev1.1.6'), rep('v-avc', 'avc1.640028')] });
			const manifest = dashManifest([audio, video]);
			const out = dropCodecs(['hev1'])(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			const sets = out.mpd.periods[0]!.adaptationSets;
			expect(sets[0]).toBe(audio); // audio set untouched → same reference
			expect(sets[1]).not.toBe(video); // video set was edited → new reference
		});

		test('a no-op transform returns the exact same manifest reference', () => {
			const manifest = dashManifest([set({ representations: [rep('v', 'avc1.640028')] })]);
			expect(dropCodecs(['hev1'])(manifest)).toBe(manifest); // nothing matched → identity
		});
	});

	describe('DASH: an AdaptationSet that states neither contentType nor mimeType', () => {
		const mpdWith = (sets: string) => parseManifest(`<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10S" minBufferTime="PT2S">
 <Period id="p">${sets}</Period>
</MPD>`);
		const kindsOf = (manifest: Manifest) => {
			const kinds: string[] = [];
			filterRenditions((r) => {
				kinds.push(r.kind);
				return true;
			})(manifest);
			return kinds;
		};
		const idsLeft = (manifest: Manifest) => {
			const out = keepCodecs(['avc1', 'avc3'], 'video')(manifest);
			return out.format === 'dash'
				? out.mpd.periods[0]!.adaptationSets.flatMap(set => set.representations.map(rep => rep.id))
				: [];
		};

		// ISO/IEC 23009-1 makes both attributes optional, and the parser already resolves one from the
		// other, so with neither there is nothing left but `@codecs` to say what the set carries.
		test('takes its kind from the codecs, on the Representation or the set', () => {
			const onRep = mpdWith('<AdaptationSet><Representation id="r" codecs="hvc1.1.6.L93.b0" bandwidth="2000000" width="1280" height="720"/></AdaptationSet>');
			expect(kindsOf(onRep)).toEqual(['video']);
			expect(idsLeft(onRep)).toEqual([]);

			const onSet = mpdWith('<AdaptationSet codecs="hvc1.1.6.L93.b0"><Representation id="r" bandwidth="2000000" width="1280" height="720"/></AdaptationSet>');
			expect(kindsOf(onSet)).toEqual(['video']);
			expect(idsLeft(onSet)).toEqual([]);
		});

		test('audio stays out of scope of a video filter', () => {
			const audio = mpdWith('<AdaptationSet><Representation id="a" codecs="mp4a.40.2" bandwidth="128000"/></AdaptationSet>');
			expect(kindsOf(audio)).toEqual(['audio']);
			expect(idsLeft(audio)).toEqual(['a']);
		});

		test('a muxed set is video, since the picture is what a video filter must weigh', () => {
			// No RESOLUTION here and none on an HLS variant either, so the codec precedence is what
			// decides: reading `avc1,mp4a` as audio would hide the picture from a video filter
			const muxed = mpdWith('<AdaptationSet><Representation id="m" codecs="avc1.640028,mp4a.40.2" bandwidth="2000000"/></AdaptationSet>');
			expect(kindsOf(muxed)).toEqual(['video']);

			const variant = parseManifest('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.640028,mp4a.40.2"\nv.m3u8\n');
			const kinds: string[] = [];
			filterRenditions((r) => {
				kinds.push(r.kind);
				return true;
			})(variant);
			expect(kinds).toEqual(['video']);
		});

		test('a stated contentType is never second-guessed, nor an unreadable codec', () => {
			// A set stating one kind and codecs naming another is mis-authored; the stated kind wins, the
			// way a variant's stated RESOLUTION outweighs its CODECS
			const conflicting = mpdWith('<AdaptationSet contentType="video" mimeType="video/mp4" codecs="mp4a.40.2"><Representation id="v" bandwidth="128000"/></AdaptationSet>');
			expect(kindsOf(conflicting)).toEqual(['video']);

			// Thumbnails: `image` is not video, even stating a codec a filter could read
			const image = mpdWith('<AdaptationSet contentType="image" mimeType="image/jpeg" codecs="avc1.640028"><Representation id="t" bandwidth="10000" width="320" height="180"/></AdaptationSet>');
			expect(kindsOf(image)).toEqual(['other']);
			expect(idsLeft(image)).toEqual(['t']);

			const unknown = mpdWith('<AdaptationSet><Representation id="u" codecs="zzzz" bandwidth="10000"/></AdaptationSet>');
			expect(kindsOf(unknown)).toEqual(['other']);
			expect(idsLeft(unknown)).toEqual(['u']);
		});
	});

	describe('quality atoms', () => {
		test('keepCodecs keeps only listed codecs, retaining codec-less renditions', () => {
			const manifest = dashManifest([
				set({ representations: [rep('v-avc', 'avc1.640028'), rep('v-hevc', 'hev1.1.6')] }),
				set({ contentType: 'audio', representations: [rep('a-aac', 'mp4a.40.2'), rep('a-ac3', 'ac-3')] }),
			]);
			const out = keepCodecs(['avc1', 'mp4a'])(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			const ids = out.mpd.periods[0]!.adaptationSets.flatMap(s => s.representations.map(r => r.id));
			expect(ids).toEqual(['v-avc', 'a-aac']);
		});

		test('capResolution drops video above the height cap, keeps audio', () => {
			const manifest = dashManifest([
				set({ representations: [
					rep('sd', 'avc1', { width: 1280, height: 720 }),
					rep('hd', 'avc1', { width: 1920, height: 1080 }),
					rep('uhd', 'hev1', { width: 3840, height: 2160 }),
				] }),
				set({ contentType: 'audio', representations: [rep('a', 'mp4a')] }),
			]);
			const out = capResolution({ maxHeight: 1080 })(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			const ids = out.mpd.periods[0]!.adaptationSets.flatMap(s => s.representations.map(r => r.id));
			expect(ids).toEqual(['sd', 'hd', 'a']); // uhd dropped, audio kept
		});

		test('capResolution sees dimensions declared on the AdaptationSet', () => {
			const manifest = dashManifest([
				set({ width: 3840, height: 2160, representations: [rep('uhd', 'hev1')] }),
				set({ width: 1280, height: 720, representations: [rep('sd', 'avc1')] }),
				set({ width: 3840, height: 2160, representations: [rep('override', 'avc1', { height: 720 })] }),
			]);
			const out = capResolution({ maxHeight: 1080 })(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			const ids = out.mpd.periods[0]!.adaptationSets.flatMap(s => s.representations.map(r => r.id));
			expect(ids).toEqual(['sd', 'override']);
		});

		test('filterRenditions sees audioSamplingRate declared on the AdaptationSet', () => {
			const manifest = dashManifest([
				set({ contentType: 'audio', audioSamplingRate: 48_000, representations: [rep('a48', 'mp4a')] }),
				set({ contentType: 'audio', audioSamplingRate: 44_100, representations: [rep('a44', 'mp4a')] }),
			]);
			const out = filterRenditions(r => r.sampleRate === 48_000)(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			const ids = out.mpd.periods[0]!.adaptationSets.flatMap(s => s.representations.map(r => r.id));
			expect(ids).toEqual(['a48']);
		});

		test('a kind-scoped bound leaves every other kind untouched', () => {
			const manifest = dashManifest([
				set({ representations: [
					rep('v-low', 'avc1', { bandwidth: 400_000 }),
					rep('v-high', 'avc1', { bandwidth: 3_000_000 }),
				] }),
				set({ contentType: 'audio', representations: [rep('a', 'mp4a', { bandwidth: 128_000 })] }),
			]);

			// A video floor must not drop audio that legitimately sits below it
			const out = filterBitrate({ min: 1_000_000, kind: 'video' })(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			const ids = out.mpd.periods[0]!.adaptationSets.flatMap(s => s.representations.map(r => r.id));
			expect(ids).toEqual(['v-high', 'a']);

			// Unscoped, the same bound takes the audio with it
			const unscoped = filterBitrate({ min: 1_000_000 })(manifest);
			if (unscoped.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(unscoped.mpd.periods[0]!.adaptationSets.flatMap(s => s.representations.map(r => r.id)))
				.toEqual(['v-high']);
		});

		test('capResolution takes a floor as well as a ceiling', () => {
			const manifest = dashManifest([set({ representations: [
				rep('sd', 'avc1', { width: 640, height: 360 }),
				rep('hd', 'avc1', { width: 1280, height: 720 }),
				rep('uhd', 'avc1', { width: 3840, height: 2160 }),
			] })]);

			const out = capResolution({ minHeight: 480, maxHeight: 1080 })(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets[0]!.representations.map(r => r.id)).toEqual(['hd']);
		});

		test('a codec filter can be scoped so it leaves other kinds alone', () => {
			const ladder = dashManifest([
				set({ representations: [rep('v-720', 'avc1.640028'), rep('v-1080', 'avc1.640032')] }),
				set({ contentType: 'audio', representations: [rep('a-lc', 'mp4a.40.2'), rep('a-he', 'mp4a.40.5')] }),
			]);
			const ids = (manifest: Manifest) => manifest.format === 'dash'
				? manifest.mpd.periods[0]!.adaptationSets.flatMap(s => s.representations.map(r => r.id))
				: [];

			// Scoped to audio, the video ladder is untouched
			expect(ids(keepCodecs(['mp4a.40.2'], 'audio')(ladder))).toEqual(['v-720', 'v-1080', 'a-lc']);

			// Unscoped, every video rendition fails the list and is dropped with it
			expect(ids(keepCodecs(['mp4a.40.2'])(ladder))).toEqual(['a-lc']);

			// dropCodecs scopes the same way
			expect(ids(dropCodecs(['avc1'], 'audio')(ladder))).toEqual(['v-720', 'v-1080', 'a-lc', 'a-he']);
		});

		test('a codec string with a profile separates AAC-LC from both HE-AAC profiles', () => {
			// mp4a.40.29 (HE-AAC v2) is the case a prefix match gets wrong: it starts with 'mp4a.40.2'
			const manifest = dashManifest([set({ contentType: 'audio', representations: [
				rep('aac-lc', 'mp4a.40.2'),
				rep('he-aac', 'mp4a.40.5'),
				rep('he-aac-v2', 'mp4a.40.29'),
			] })]);
			const ids = (m: Manifest) => m.format === 'dash'
				? m.mpd.periods[0]!.adaptationSets[0]!.representations.map(r => r.id)
				: [];

			expect(ids(keepCodecs(['mp4a.40.2'])(manifest))).toEqual(['aac-lc']);
			expect(ids(keepCodecs(['mp4a.40.29'])(manifest))).toEqual(['he-aac-v2']);
			expect(ids(keepCodecs(['mp4a.40.5', 'mp4a.40.29'])(manifest))).toEqual(['he-aac', 'he-aac-v2']);

			// dropCodecs shares the same matcher, so the collision would show up inverted there
			expect(ids(dropCodecs(['mp4a.40.2'])(manifest))).toEqual(['he-aac', 'he-aac-v2']);

			// A bare fourcc still matches every profile, as it always has
			expect(ids(keepCodecs(['mp4a'])(manifest))).toEqual(['aac-lc', 'he-aac', 'he-aac-v2']);
		});

		test('filterBitrate keeps renditions within the range', () => {
			const manifest = dashManifest([set({ representations: [
				rep('low', 'avc1', { bandwidth: 800_000 }),
				rep('mid', 'avc1', { bandwidth: 3_000_000 }),
				rep('high', 'avc1', { bandwidth: 12_000_000 }),
			] })]);
			const out = filterBitrate({ max: 9_000_000 })(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets[0]!.representations.map(r => r.id)).toEqual(['low', 'mid']);
		});

		test('filterFramerate keeps renditions within the range', () => {
			const manifest = dashManifest([set({ representations: [
				rep('p25', 'avc1', { frameRate: { numerator: 25, denominator: 1 } }),
				rep('p30', 'avc1', { frameRate: { numerator: 30000, denominator: 1001 } }),
				rep('p60', 'avc1', { frameRate: { numerator: 60, denominator: 1 } }),
			] })]);
			const out = filterFramerate({ max: 30 })(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets[0]!.representations.map(r => r.id)).toEqual(['p25', 'p30']);
		});

		test('filterChannels drops surround audio, keeps stereo and non-audio', () => {
			const mpeg = 'urn:mpeg:dash:23003:3:audio_channel_configuration:2011';
			const manifest = dashManifest([
				set({ representations: [rep('video', 'avc1', { width: 1920, height: 1080 })] }),
				set({ contentType: 'audio', representations: [
					rep('stereo', 'mp4a.40.2', { audioChannelConfigurations: [{ schemeIdUri: mpeg, value: '2' }] }),
					rep('surround', 'ec-3', { audioChannelConfigurations: [{ schemeIdUri: mpeg, value: '6' }] }),
				] }),
			]);
			const out = filterChannels({ max: 2 })(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			const ids = out.mpd.periods[0]!.adaptationSets.flatMap(s => s.representations.map(r => r.id));
			expect(ids).toEqual(['video', 'stereo']); // surround dropped, video (null channels) kept
		});

		test('filterChannels (HLS) reaches audio media groups and prunes dangling variant refs', () => {
			const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stereo",NAME="en",LANGUAGE="en",CHANNELS="2",URI="a/stereo.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="surround",NAME="en",LANGUAGE="en",CHANNELS="6",URI="a/surround.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=5000000,CODECS="avc1.640028,ec-3",AUDIO="surround"
v/hi.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.64001f,mp4a.40.2",AUDIO="stereo"
v/lo.m3u8
`;
			const out = filterChannels({ max: 2 })(parseManifest(master));
			if (out.format !== 'hls' || out.playlist.kind !== 'master') {
				throw new Error('expected hls master');
			}
			// The 6-channel audio group is dropped (previously invisible to the filter); stereo survives.
			expect(out.playlist.media.map(m => m.groupId)).toEqual(['stereo']);
			// Each variant here names one audio group, so the one that named "surround" goes with it. Leaving
			// it behind would put a silent 5 Mb/s rung above a 2 Mb/s rung that has audio.
			expect(out.playlist.variants.map(v => v.uri)).toEqual(['v/lo.m3u8']);
			expect(out.playlist.variants[0]!.audioGroup).toBe('stereo');
		});

		test('filterChannels resolves CICP index and Dolby hex-mask schemes', () => {
			const cicp = 'urn:mpeg:mpegB:cicp:ChannelConfiguration';
			const dolby = 'tag:dolby.com,2014:dash:audio_channel_configuration:2011';
			const manifest = dashManifest([set({ contentType: 'audio', representations: [
				rep('cicp-71', 'ec-3', { audioChannelConfigurations: [{ schemeIdUri: cicp, value: '7' }] }), // 7.1 → 8
				rep('dolby-51', 'ec-3', { audioChannelConfigurations: [{ schemeIdUri: dolby, value: 'F801' }] }), // mask → 6
				rep('stereo', 'mp4a.40.2', { audioChannelConfigurations: [{ schemeIdUri: cicp, value: '2' }] }),
			] })]);
			const out = filterChannels({ max: 6 })(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets[0]!.representations.map(r => r.id)).toEqual(['dolby-51', 'stereo']);
		});

		test('filterChannels keeps the AudioChannelConfiguration descriptor through serialization', () => {
			const mpeg = 'urn:mpeg:dash:23003:3:audio_channel_configuration:2011';
			const manifest = dashManifest([set({ contentType: 'audio', representations: [
				rep('a-51', 'ec-3', { audioChannelConfigurations: [{ schemeIdUri: mpeg, value: '6' }] }),
				rep('a-stereo', 'mp4a.40.2', { audioChannelConfigurations: [{ schemeIdUri: mpeg, value: '2' }] }),
			] })]);
			const out = filterChannels({ max: 2 })(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.periods[0]!.adaptationSets[0]!.representations.map(r => r.id)).toEqual(['a-stereo']);
			// The surviving rendition's descriptor is emitted back (lossless round-trip through the serializer).
			expect(serializeManifest(out)).toContain(`<AudioChannelConfiguration schemeIdUri="${mpeg}" value="2"`);
		});

		test('dropByColorRange (HLS) drops HDR variants, keeps SDR and unmarked', () => {
			const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=12000000,CODECS="hvc1.2.4.L153.B0",RESOLUTION=3840x2160,VIDEO-RANGE=PQ
uhd-hdr.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=6000000,CODECS="hvc1.2.4.L150.B0",RESOLUTION=3840x2160,VIDEO-RANGE=HLG
uhd-hlg.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4000000,CODECS="avc1.640028",RESOLUTION=1920x1080,VIDEO-RANGE=SDR
hd-sdr.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.64001f",RESOLUTION=1280x720
sd.m3u8
`;
			const out = dropByColorRange(['PQ', 'HLG'])(parseManifest(master));
			if (out.format !== 'hls' || out.playlist.kind !== 'master') {
				throw new Error('expected hls master');
			}
			expect(out.playlist.variants.map(v => v.uri)).toEqual(['hd-sdr.m3u8', 'sd.m3u8']); // HDR dropped, SDR + unmarked kept
			expect(serializeManifest(out)).toContain('VIDEO-RANGE=SDR'); // survives round-trip
		});

		test('dropByColorRange (DASH) reads CICP TransferCharacteristics, keeps SDR and audio', () => {
			const transfer = 'urn:mpeg:mpegB:cicp:TransferCharacteristics';
			const manifest = dashManifest([
				set({ representations: [
					rep('hdr', 'hvc1.2.4', { essentialProperties: [{ schemeIdUri: transfer, value: '16', id: null }] }), // PQ
					rep('sdr', 'avc1', { essentialProperties: [{ schemeIdUri: transfer, value: '1', id: null }] }), // BT.709 SDR
					rep('unmarked', 'avc1'),
				] }),
				set({ contentType: 'audio', representations: [rep('a', 'mp4a')] }),
			]);
			const out = dropByColorRange(['PQ', 'HLG'])(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			const ids = out.mpd.periods[0]!.adaptationSets.flatMap(s => s.representations.map(r => r.id));
			expect(ids).toEqual(['sdr', 'unmarked', 'a']); // only the PQ rendition dropped
			expect(serializeManifest(out)).toContain(`<EssentialProperty schemeIdUri="${transfer}" value="1"`);
		});

		test('filterRenditions HLS master filters variants by the predicate', () => {
			const out = filterRenditions(r => (r.bandwidth ?? 0) <= 4_000_000)(parseManifest(HLS_MASTER));
			if (out.format !== 'hls' || out.playlist.kind !== 'master') {
				throw new Error('expected hls master');
			}
			expect(out.playlist.variants).toHaveLength(1);
			expect(out.playlist.variants[0]!.bandwidth).toBe(3_000_000);
		});
	});

	describe('drm', () => {
		const widevinePssh = new Uint8Array([0, 1, 2, 3]);
		const playreadyPro = new Uint8Array([9, 8, 7, 6, 5]);
		const options = {
			scheme: 'cbcs' as const,
			defaultKid: hexStringToBytes('1234567890abcdef1234567890abcdef'),
			systems: [
				{ uuid: WIDEVINE_SYSTEM_ID, pssh: psshBox(WIDEVINE_SYSTEM_ID, widevinePssh) },
				{ uuid: PLAYREADY_SYSTEM_ID, pssh: psshBox(PLAYREADY_SYSTEM_ID, playreadyPro) },
				{ uuid: FAIRPLAY_SYSTEM_ID },
			],
			fairplayKeyUri: 'skd://12345678-90ab-cdef-1234-567890abcdef',
		};

		test('DASH: prepends mp4protection + per-system ContentProtection, skips FairPlay', () => {
			const manifest = dashManifest([set({ representations: [rep('v', 'avc1.640028')] })]);
			const out = drm(options)(manifest);
			const text = serializeManifest(out);
			expect(text).toContain('schemeIdUri="urn:mpeg:dash:mp4protection:2011"');
			expect(text).toContain('value="cbcs"');
			expect(text).toContain('cenc:default_KID="12345678-90ab-cdef-1234-567890abcdef"');
			expect(text).toContain(`schemeIdUri="urn:uuid:${WIDEVINE_SYSTEM_ID}"`);
			expect(text).toContain(`schemeIdUri="urn:uuid:${PLAYREADY_SYSTEM_ID}"`);
			expect(text).not.toContain(FAIRPLAY_SYSTEM_ID); // DASH cannot signal FairPlay
			expect(text).toContain('<cenc:pssh>');
		});

		test('drmAdaptationSet writes what drm() writes onto that set', () => {
			const one = set({ representations: [rep('v', 'avc1.640028')] });

			// The whole-manifest transform is the reference: a set signalled on its own must come out
			// with exactly the ContentProtection drm() would have put on it.
			const viaManifest = drm(options)(dashManifest([one]));
			assert(viaManifest.format === 'dash');
			const expected = viaManifest.mpd.periods[0]!.adaptationSets[0]!.contentProtections;

			expect(drmAdaptationSet(one, options).contentProtections).toEqual(expected);
		});

		test('drmAdaptationSet keeps the set\'s own ContentProtection, after the ones it adds', () => {
			const existing = { ...set({ representations: [rep('v', 'avc1.640028')] }) };
			const mine = drmAdaptationSet(existing, options).contentProtections;
			const added = drmAdaptationSet({ ...existing, contentProtections: [] }, options).contentProtections;
			expect(mine).toEqual([...added, ...existing.contentProtections]);
		});

		test('HLS media: one #EXT-X-KEY per system (widevine data, playready PRO, fairplay skd)', () => {
			const media = parseManifest(HLS_MEDIA);
			const out = drm(options)(media);
			if (out.format !== 'hls' || out.playlist.kind !== 'media') {
				throw new Error('expected hls media');
			}
			expect(out.playlist.segments[0]!.keys).toHaveLength(3);
			const text = serializeManifest(out);
			expect(text.match(/#EXT-X-KEY:/g)).toHaveLength(3);
			expect(text).toContain(`KEYFORMAT="urn:uuid:${WIDEVINE_SYSTEM_ID}"`);
			expect(text).toContain('KEYFORMAT="com.microsoft.playready"');
			expect(text).toContain('KEYFORMAT="com.apple.streamingkeydelivery"');
			expect(text).toContain('URI="skd://12345678-90ab-cdef-1234-567890abcdef"');
			// PlayReady key carries the PRO (pssh data payload), not the whole pssh box.
			expect(text).toContain('charset=UTF-16');
		});

		test('one drm() call does not call the same content cenc in DASH and cbcs in HLS', () => {
			// `drm()` used its `scheme` for the DASH mp4protection descriptor and dropped it on the
			// way to the HLS keys, so a cenc stream's playlist said SAMPLE-AES - which 4.4.4.4
			// defines as the cbcs scheme - while its own MPD said cenc. A player trusting the
			// playlist decrypts in the wrong mode.
			const cenc = {
				...options,
				scheme: 'cenc' as const,
				// FairPlay is cbcs only and is refused under cenc, so this ladder is the two systems
				// that do support it
				systems: options.systems.filter(system => system.uuid !== FAIRPLAY_SYSTEM_ID),
				fairplayKeyUri: undefined,
			};

			const mpd = serializeManifest(drm(cenc)(
				dashManifest([set({ representations: [rep('v', 'avc1.640028')] })]),
			));
			const playlist = serializeManifest(drm(cenc)(parseManifest(HLS_MEDIA)));

			expect(mpd).toContain('value="cenc"');
			expect(playlist).toContain('METHOD=SAMPLE-AES-CTR');
			expect(playlist).not.toMatch(/METHOD=SAMPLE-AES[^-]/);

			// And cbcs still says what it always said
			expect(serializeManifest(drm(options)(parseManifest(HLS_MEDIA))))
				.toMatch(/METHOD=SAMPLE-AES[^-]/);
		});

		test('HLS master: unchanged (keys live in media playlists)', () => {
			const master = parseManifest(HLS_MASTER);
			expect(drm(options)(master)).toBe(master);
		});

		test('does not mutate the input', () => {
			const manifest = dashManifest([set({ representations: [rep('v', 'avc1.640028')] })]);
			const before = JSON.stringify(manifest);
			drm(options)(manifest);
			expect(JSON.stringify(manifest)).toBe(before);
		});
	});

	describe('mapSegmentUrls', () => {
		const HLS_MEDIA_MULTI = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:6
#EXT-X-MAP:URI="init.mp4"
#EXTINF:6.000,
seg-0.m4s
#EXTINF:6.000,
seg-1.m4s
#EXT-X-ENDLIST
`;

		test('HLS media: rewrites segment + init URIs, with the sticky map rewritten once', () => {
			const calls: Array<[string, string]> = [];
			const out = mapSegmentUrls((url, kind) => {
				calls.push([kind, url]);
				return `/proxy/${kind}/${url}`;
			})(parseManifest(HLS_MEDIA_MULTI));
			if (out.format !== 'hls' || out.playlist.kind !== 'media') {
				throw new Error('expected hls media');
			}
			expect(out.playlist.segments.map(s => s.uri)).toEqual(['/proxy/segment/seg-0.m4s', '/proxy/segment/seg-1.m4s']);
			// The shared #EXT-X-MAP is rewritten once and both segments point at the same object.
			expect(out.playlist.segments[0]!.map!.uri).toBe('/proxy/init/init.mp4');
			expect(out.playlist.segments[1]!.map).toBe(out.playlist.segments[0]!.map);
			expect(calls.filter(([k]) => k === 'init')).toHaveLength(1);
			expect(calls.filter(([k]) => k === 'segment')).toHaveLength(2);
		});

		test('HLS media: mapper gets a per-kind 0-based index in playback order', () => {
			const out = mapSegmentUrls((_url, kind, index) => `/proxy/${kind}/${index}`)(parseManifest(HLS_MEDIA_MULTI));
			if (out.format !== 'hls' || out.playlist.kind !== 'media') {
				throw new Error('expected hls media');
			}
			// segments number 0, 1 independently of the sticky init (which is index 0 of its own kind).
			expect(out.playlist.segments.map(s => s.uri)).toEqual(['/proxy/segment/0', '/proxy/segment/1']);
			expect(out.playlist.segments[0]!.map!.uri).toBe('/proxy/init/0');
		});

		test('HLS master: rewrites variant URIs', () => {
			const out = mapSegmentUrls((url, kind) => `${kind}:${url}`)(parseManifest(HLS_MASTER));
			if (out.format !== 'hls' || out.playlist.kind !== 'master') {
				throw new Error('expected hls master');
			}
			expect(out.playlist.variants.map(v => v.uri)).toEqual(['variant:hevc/1080.m3u8', 'variant:avc/1080.m3u8']);
		});

		test('DASH: rewrites SegmentTemplate media/init and BaseURLs by kind', () => {
			const manifest = dashManifest(
				[set({ representations: [{
					...rep('v', 'avc1.640028'),
					segmentTemplate: {
						...mpdSegmentTemplate({ media: '$RepresentationID$/$Number$.m4s', initialization: '$RepresentationID$/init.mp4', startNumber: 1, timescale: 1 }),
						presentationTimeOffset: 0,
						availabilityTimeOffset: 0,
						availabilityTimeComplete: true,
						timeline: null,
					},
				}] })],
				['origin/'],
			);
			const out = mapSegmentUrls((url, kind) => `${kind}|${url}`)(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			expect(out.mpd.baseURLs)
				.toEqual([{ value: 'baseUrl|origin/', serviceLocation: null }]);
			const template = out.mpd.periods[0]!.adaptationSets[0]!.representations[0]!.segmentTemplate!;
			expect(template.media).toBe('segment|$RepresentationID$/$Number$.m4s');
			expect(template.initialization).toBe('init|$RepresentationID$/init.mp4');
		});

		test('does not mutate the input', () => {
			const manifest = parseManifest(HLS_MEDIA_MULTI);
			const before = serializeManifest(manifest);
			mapSegmentUrls(url => `/x/${url}`)(manifest);
			expect(serializeManifest(manifest)).toBe(before);
		});
	});

	describe('toSegmentTemplate', () => {
		const template: SegmentTemplate = {
			...mpdSegmentTemplate({
				media: '/proxy/$Number$.m4s',
				initialization: '/proxy/init',
				startNumber: 1,
				timescale: 48000,
			}),
			timeline: [{ t: 0, d: 96000, r: 4 }],
		};

		test('replaces SegmentBase with the built SegmentTemplate and drops the single-file BaseURL', () => {
			const byteRangeRep = {
				...rep('v', 'avc1.640028', { baseURLs: [{ value: 'video.mp4', serviceLocation: null }] }),
				segmentBase: {
					timescale: 48000,
					presentationTimeOffset: 0,
					indexRange: { start: 0, end: 999 },
					indexRangeExact: null,
					initialization: { sourceURL: null, range: { start: 0, end: 799 } },
					representationIndex: null,
					bitstreamSwitching: null,
					failoverContent: null,
				},
			};
			const manifest = dashManifest([set({ representations: [byteRangeRep] })]);
			const out = toSegmentTemplate(() => template)(manifest);
			if (out.format !== 'dash') {
				throw new Error('expected dash');
			}
			const outRep = out.mpd.periods[0]!.adaptationSets[0]!.representations[0]!;
			expect(outRep.segmentBase).toBeNull();
			expect(outRep.segmentTemplate).toBe(template);
			expect(outRep.baseURLs).toEqual([]);
		});

		test('leaves a Representation untouched when build returns null, and non-SegmentBase reps', () => {
			const manifest = dashManifest([set({ representations: [rep('v', 'avc1.640028')] })]); // no segmentBase
			expect(toSegmentTemplate(() => template)(manifest)).toBe(manifest); // identity: nothing eligible
		});
	});
});

// Apple's own advanced example, as vendored in test/fixtures: three audio groups whose codecs are
// stated nowhere but across the 54 variants that name them (a1 = AAC, a2 = AC-3, a3 = E-AC-3). Apple
// authored that mapping, so it is an oracle our own code had no hand in - a wrong derivation keeps the
// wrong group.
const APPLE_MASTER = readFileSync(
	path.join(
		new URL('.', import.meta.url).pathname,
		'../fixtures/hls/devstreaming-cdn.apple.com/videos/streaming/examples/bipbop_adv_example_hevc/master.m3u8',
	),
	'utf8',
);

const DEMUXED_MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",LANGUAGE="en",DEFAULT=YES,SAMPLE-RATE=48000,URI="aac/en.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="ac3",NAME="English (AC-3)",LANGUAGE="en",SAMPLE-RATE=44100,URI="ac3/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3128000,CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1920x1080,AUDIO="aac"
v/1080-aac.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3448000,CODECS="avc1.640028,ac-3",RESOLUTION=1920x1080,AUDIO="ac3"
v/1080-ac3.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"
a/aac-only.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=448000,CODECS="ac-3"
a/ac3-only.m3u8
`;

const MUXED_MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=3128000,CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1920x1080
v/1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1128000,CODECS="avc1.64001f,mp4a.40.2",RESOLUTION=1280x720
v/720.m3u8
`;

const master = (manifest: Manifest) => {
	if (manifest.format !== 'hls' || manifest.playlist.kind !== 'master') {
		throw new Error('expected hls master');
	}
	return manifest.playlist;
};

const audioGroupIds = (manifest: Manifest) =>
	master(manifest).media.filter(rendition => rendition.type === 'AUDIO').map(rendition => rendition.groupId);

describe('HLS master: audio renditions are filtered by the codec their variants state', () => {
	// The mapping, read off Apple's file: the codec each group's variants name beside the video one
	const APPLE_GROUP_CODEC = [
		{ groupId: 'a1', codec: 'mp4a.40.2' },
		{ groupId: 'a2', codec: 'ac-3' },
		{ groupId: 'a3', codec: 'ec-3' },
	];

	test.for(APPLE_GROUP_CODEC)('keepCodecs keeps only group $groupId for $codec', ({ groupId, codec }) => {
		const out = keepCodecs([codec], 'audio')(parseManifest(APPLE_MASTER));

		expect(audioGroupIds(out)).toEqual([groupId]);

		// Each of Apple's three audio groups is named by the same 18 variants
		const variants = master(out).variants;
		expect(variants).toHaveLength(18);
		expect(variants.every(variant => variant.audioGroup === groupId)).toBe(true);
		expect(variants.every(variant => variant.codecs!.split(',').includes(codec))).toBe(true);

		expect(master(out).iFrameStreams).toHaveLength(master(parseManifest(APPLE_MASTER)).iFrameStreams.length);
	});

	test('dropCodecs removes the groups whose variants state a listed codec', () => {
		const out = dropCodecs(['ac-3', 'ec-3'], 'audio')(parseManifest(APPLE_MASTER));

		expect(audioGroupIds(out)).toEqual(['a1']);
		expect(master(out).variants).toHaveLength(18);
	});

	test('a variant that loses its audio group is dropped, not left silent', () => {
		const out = keepCodecs(['ac-3'], 'audio')(parseManifest(DEMUXED_MASTER));

		expect(audioGroupIds(out)).toEqual(['ac3']);
		expect(master(out).variants.map(variant => variant.uri)).toEqual(['v/1080-ac3.m3u8', 'a/ac3-only.m3u8']);
		expect(serializeManifest(out)).not.toContain('mp4a');
	});

	test('an audio-only variant is weighed as audio, not as video', () => {
		const kept = master(keepCodecs(['mp4a'], 'audio')(parseManifest(DEMUXED_MASTER)));
		expect(kept.variants.map(variant => variant.uri)).toEqual(['v/1080-aac.m3u8', 'a/aac-only.m3u8']);

		const untouched = master(keepCodecs(['avc1'], 'video')(parseManifest(DEMUXED_MASTER)));
		expect(untouched.variants.map(variant => variant.uri)).toContain('a/aac-only.m3u8');
	});

	test('a stated resolution outweighs a CODECS list that names no video', () => {
		// Authored wrong on purpose: the video entry is missing from CODECS
		const manifest = parseManifest(`#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=3128000,CODECS="mp4a.40.2",RESOLUTION=1920x1080
v/1080.m3u8
`);
		expect(keepCodecs(['ac-3'], 'audio')(manifest)).toBe(manifest);
	});

	test('muxed audio is left alone, since no transform can demux it', () => {
		const manifest = parseManifest(MUXED_MASTER);
		expect(keepCodecs(['ac-3'], 'audio')(manifest)).toBe(manifest);
		expect(dropCodecs(['mp4a'], 'audio')(manifest)).toBe(manifest);
	});

	test('an untouched master keeps its exact reference', () => {
		const manifest = parseManifest(APPLE_MASTER);
		expect(keepCodecs(['mp4a', 'ac-3', 'ec-3'], 'audio')(manifest)).toBe(manifest);
	});

	test('a dropped subtitles group clears the ref and the subtitle codec it stated', () => {
		const withSubs = `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subs/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3128000,CODECS="avc1.640028,mp4a.40.2,wvtt",RESOLUTION=1920x1080,SUBTITLES="subs"
v/1080.m3u8
`;
		const out = master(dropSubtitles()(parseManifest(withSubs)));

		expect(out.variants).toHaveLength(1);
		expect(out.variants[0]!.subtitlesGroup).toBeNull();
		expect(out.variants[0]!.codecs).toBe('avc1.640028,mp4a.40.2');
	});

	test('a filter nothing satisfies returns an empty manifest, for the caller to weigh', () => {
		// `['ec-3']` would not do here: unscoped, it keeps the 18 variants whose CODECS name ec-3.
		const hls = master(keepCodecs(['vp09'])(parseManifest(APPLE_MASTER)));
		expect(hls.variants).toEqual([]);
		expect(hls.iFrameStreams).toEqual([]);

		// Both state no codec, so a codec list cannot judge them and the documented rule keeps them.
		expect(hls.media.map(rendition => `${rendition.type}:${rendition.groupId}`))
			.toEqual(['CLOSED-CAPTIONS:cc', 'SUBTITLES:sub1']);

		const dash = keepCodecs(['ec-3'])(
			dashManifest([set({ contentType: 'audio', representations: [rep('a', 'mp4a.40.2')] })]),
		);
		if (dash.format !== 'dash') {
			throw new Error('expected dash');
		}
		expect(dash.mpd.periods).toHaveLength(1);
		expect(dash.mpd.periods[0]!.adaptationSets).toEqual([]);
	});

	test('an emptied DASH Period is kept, so the timeline keeps covering what it claims', () => {
		// Pruning the middle one left the survivors covering 0-10 and 20-30, with the MPD still saying 30.
		const manifest: Manifest = {
			format: 'dash',
			mpd: {
				...mpdFactory({
					type: 'static',
					mediaPresentationDuration: 30,
					periods: [
						mpdPeriod({ id: 'a', start: 0, duration: 10, adaptationSets: [set({ representations: [rep('a-v', 'avc1.640028')] })] }),
						mpdPeriod({ id: 'b', start: 10, duration: 10, adaptationSets: [set({ representations: [rep('b-v', 'hev1.1.6')] })] }),
						mpdPeriod({ id: 'c', start: 20, duration: 10, adaptationSets: [set({ representations: [rep('c-v', 'avc1.640028')] })] }),
					],
				}),
				baseURLs: [],
			},
		};
		const out = dropCodecs(['hev1'])(manifest);
		if (out.format !== 'dash') {
			throw new Error('expected dash');
		}

		expect(out.mpd.periods.map(p => p.id)).toEqual(['a', 'b', 'c']);
		expect(out.mpd.periods[1]!.adaptationSets).toEqual([]);
		const covered = out.mpd.periods.reduce((sum, p) => sum + (p.duration ?? 0), 0);
		expect(covered).toBe(out.mpd.mediaPresentationDuration);
	});

	test('filterRenditions sees an EXT-X-MEDIA SAMPLE-RATE', () => {
		const out = filterRenditions(r => r.kind !== 'audio' || r.sampleRate === 48_000)(parseManifest(DEMUXED_MASTER));
		expect(audioGroupIds(out)).toEqual(['aac']);
	});
});
