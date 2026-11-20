/*!
 * Copyright (c) 2026-present, Vanilagy and contributors
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

// Everything that travels with the media rather than as media - an ID3 tag, an SCTE-35 section, a
// private PES payload - has to answer one question: which segment does this time belong to? A
// segmented output opens a muxer per segment and one per variant, so that question is asked once per
// segment per playlist, and a wrong answer is invisible in the bytes of any single segment.
//
// So this does not test a feature. It places items at every cut the pipeline chooses, a millisecond
// past each, and halfway between, then reads back which segment each one landed in and checks it
// against the window the *playlist* announces for that segment. The cuts are learned from a first run
// rather than predicted, which is what makes a boundary case a boundary case: an item stated exactly
// on a cut belongs to the segment that opens there.

import { describe, expect, test } from 'vitest';
import { registerMediabunnyServer } from '@mediabunny/server';
import { ALL_FORMATS } from '../../src/input-format.js';
import { Input } from '../../src/input.js';
import { Output, OutputTrackGroup } from '../../src/output.js';
import { CmafOutputFormat, HlsOutputFormat, MpegTsOutputFormat } from '../../src/output-format.js';
import { BufferSource, FilePathSource } from '../../src/source.js';
import { BufferTarget, PathedTarget } from '../../src/target.js';
import { EncodedAudioPacketSource, EncodedVideoPacketSource, SubtitleCueSource } from '../../src/media-source.js';
import { EncodedPacketSink } from '../../src/media-sink.js';
import type { EncodedPacket } from '../../src/packet.js';
import { addId3Metadata } from '../../src/mpeg-ts/id3-output.js';
import { addScte35Section } from '../../src/mpeg-ts/scte35-output.js';
import { readPrivatePesPayloads } from '../../src/mpeg-ts/private-streams.js';
import { readScte35Sections } from '../../src/mpeg-ts/scte35.js';
import { readEmsgs } from '../../src/emsg.js';
import { Conversion } from '../../src/conversion.js';
import { rawPesTimestamps } from './_pes-timestamps.js';
import { Logging } from '../../src/logging.js';
import { arrivalModel, pesSpans } from './_arrival.js';

registerMediabunnyServer();

const SOURCE = new URL('../public/demo.mp4', import.meta.url).pathname;
const ID3_PID = 0x1e2;
const TARGET_DURATION = 1;

/** An ID3v2.4 tag whose one TXXX frame carries `label`, so a tag read back names the probe it is. */
const id3Tag = (label: string) => {
	const body = [0x03, ...[...label].map(c => c.charCodeAt(0)), 0];
	const frame = [0x54, 0x58, 0x58, 0x58, 0, 0, 0, body.length, 0, 0, ...body];
	const size = frame.length;
	return new Uint8Array([
		0x49, 0x44, 0x33, 0x04, 0x00, 0x00,
		(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f,
		...frame,
	]);
};

/** The label back out of such a tag: the TXXX body runs from the encoding byte to the terminator. */
const labelOf = (tag: Uint8Array) => {
	const text = new TextDecoder().decode(tag);
	const at = text.indexOf('TXXX');
	return at === -1 ? '' : text.slice(at + 11, text.length - 1);
};

/** MPEG-2 CRC-32, so the section this test hands over is one a reader will accept. */
const crc32Mpeg = (data: Uint8Array) => {
	let crc = 0xffffffff;
	for (const byte of data) {
		crc ^= byte << 24;
		for (let bit = 0; bit < 8; bit++) {
			crc = (crc & 0x80000000) ? ((crc << 1) ^ 0x04c11db7) : (crc << 1);
			crc >>>= 0;
		}
	}
	return crc >>> 0;
};

/**
 * A `splice_null` section: it states no time, so it rides the next segment written, and no direction,
 * which the caller's own `outOfNetwork` and `breakDuration` then supply.
 */
const spliceNull = () => {
	const body = [0x00, 0x00, 0, 0, 0, 0, 0x00, 0x0f, 0xf0, 0x00, 0x00, 0x00, 0x00];
	const length = body.length + 4;
	const head = new Uint8Array([0xfc, 0x30 | ((length >> 8) & 0x0f), length & 0xff, ...body]);
	const out = new Uint8Array(head.length + 4);
	out.set(head);
	const crc = crc32Mpeg(head);
	new DataView(out.buffer).setUint32(out.length - 4, crc);
	return out;
};

type WrittenSegment = {
	/** What the playlist announces for it, which is what a player sums to place the segment. */
	duration: number;
	/**
	 * Where its media actually begins: the earliest presentation time of any track in its own bytes.
	 * Read back rather than computed, so it is a reference the pipeline's own arithmetic cannot move.
	 */
	mediaStart: number;
	labels: string[];
};

type Written = {
	/** Per playlist, the segments it announced, in order. */
	playlists: Map<string, WrittenSegment[]>;
};

/** The earliest presentation time across the tracks of one segment, read out of the segment itself. */
const mediaStartOf = async (bytes: Uint8Array, init: Uint8Array | null) => {
	using input = new Input({
		source: new BufferSource(init ? new Uint8Array([...init, ...bytes]) : bytes),
		formats: ALL_FORMATS,
	});

	let earliest = Infinity;
	for (const track of await input.getTracks()) {
		const packet = await new EncodedPacketSink(track).getFirstPacket();
		if (packet) {
			earliest = Math.min(earliest, packet.timestamp);
		}
	}

	return earliest;
};

const write = async (options: {
	segments: 'mpeg-ts' | 'cmaf';
	variants: number;
	live: boolean;
	probes: { time: number; label: string }[];
}): Promise<Written> => {
	using input = new Input({ source: new FilePathSource(SOURCE), formats: ALL_FORMATS });
	const track = (await input.getPrimaryVideoTrack())!;
	const config = (await track.getDecoderConfig())!;
	const packets: EncodedPacket[] = [];
	for await (const packet of new EncodedPacketSink(track).packets()) {
		packets.push(packet);
	}

	// Audio is not decoration here. A cut falls on a video key frame, so a video-only segment ends
	// exactly where the next one starts and every way of computing the window agrees. An audio frame
	// crosses the cut, which is what makes "the furthest this segment's packets reach" and "where the
	// next segment starts" different numbers - and an item stated exactly on a boundary land in the
	// wrong one.
	const audio = (await input.getPrimaryAudioTrack())!;
	const audioConfig = (await audio.getDecoderConfig())!;
	const audioPackets: EncodedPacket[] = [];
	for await (const packet of new EncodedPacketSink(audio).packets()) {
		audioPackets.push(packet);
	}

	const texts = new Map<string, BufferTarget>();
	// Keyed by the playlist each segment belongs to, since a variant writes its own copy of every item
	const bodies = new Map<number, Uint8Array[]>();
	// A CMAF segment is only readable with the init that declares its tracks; a TS segment carries its own
	const inits = new Map<number, Uint8Array>();

	const output = new Output({
		format: new HlsOutputFormat<BufferTarget>({
			segmentFormat: options.segments === 'cmaf'
				? new CmafOutputFormat()
				: new MpegTsOutputFormat({ timedMetadataPid: ID3_PID }),
			targetDuration: TARGET_DURATION,
			live: options.live,
			// The two timelines coincide, so a probe derived from a written window can be handed
			// straight back. That a stated time is shifted onto the output's own timeline is a
			// different question, and inband-events.test.ts asks it.
			mediaTimestampBase: 0,
			onInit: (target, info) => void inits.set(info.n, new Uint8Array(target.buffer!)),
			onSegment: (target, info) => {
				const list = bodies.get(info.playlist.n) ?? [];
				list.push(new Uint8Array(target.buffer!));
				bodies.set(info.playlist.n, list);
			},
		}),
		target: new PathedTarget('index.m3u8', (request) => {
			const target = new BufferTarget();
			if (request.path.endsWith('.m3u8')) {
				texts.set(request.path, target);
			}
			return target;
		}),
	});

	const sources: { video: EncodedVideoPacketSource; audio: EncodedAudioPacketSource }[] = [];
	for (let i = 0; i < options.variants; i++) {
		// Paired, so each variant is one playlist carrying both tracks rather than a video playlist and
		// an audio rendition that cut independently
		const videoGroup = new OutputTrackGroup();
		const audioGroup = new OutputTrackGroup();
		videoGroup.pairWith(audioGroup);

		const video = new EncodedVideoPacketSource('avc');
		const audioTrack = new EncodedAudioPacketSource('aac');
		output.addVideoTrack(video, { group: videoGroup });
		output.addAudioTrack(audioTrack, { group: audioGroup });
		sources.push({ video, audio: audioTrack });
	}
	await output.start();

	for (const probe of options.probes) {
		addId3Metadata(output, { time: probe.time, data: id3Tag(probe.label) });
	}

	for (const { video, audio: audioSource } of sources) {
		for (const packet of packets) {
			await video.add(packet, { decoderConfig: config });
		}
		for (const packet of audioPackets) {
			await audioSource.add(packet, { decoderConfig: audioConfig });
		}
	}
	await output.finalize();

	const playlists: Written['playlists'] = new Map();
	// The master playlist lists variants, not segments, so it carries no EXTINF at all. What remains is
	// the media playlists in the master's own order, which is the 1-based `n` each segment reports.
	const media = [...texts].filter(([, target]) => (
		new TextDecoder().decode(target.buffer!).includes('#EXTINF:')
	)).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));

	for (const [index, [path, target]] of media.entries()) {
		const text = new TextDecoder().decode(target.buffer!);
		const durations = [...text.matchAll(/^#EXTINF:([\d.]+)/gm)].map(match => Number(match[1]));
		const segments = bodies.get(index + 1) ?? [];
		expect(segments.length, `${path} announced ${durations.length} segments`)
			.toBe(durations.length);

		const init = inits.get(index + 1) ?? null;
		playlists.set(path, await Promise.all(durations.map(async (duration, index) => ({
			duration,
			mediaStart: await mediaStartOf(segments[index]!, init),
			labels: (options.segments === 'cmaf'
				? readEmsgs(segments[index]!).map(emsg => emsg.messageData)
				: readPrivatePesPayloads(segments[index]!, ID3_PID).map(payload => payload.data)
			).map(labelOf),
		}))));
	}

	return { playlists };
};

/**
 * The `[start, end)` each segment covers, taken from where its media actually begins rather than from
 * the durations the playlist states. A segment runs until the next one's media starts, and the last
 * one runs to infinity - everything still queued belongs to it.
 *
 * Deriving these from the announced durations instead would make the check circular: the playlist's
 * arithmetic and the placement's are the same decision, so both move together under a wrong one.
 */
const windowsOf = (segments: WrittenSegment[]) => segments.map((segment, index) => ({
	start: segment.mediaStart,
	end: index === segments.length - 1 ? Infinity : segments[index + 1]!.mediaStart,
}));

const CASES = [
	{ segments: 'mpeg-ts', variants: 1, live: false },
	{ segments: 'mpeg-ts', variants: 2, live: false },
	{ segments: 'mpeg-ts', variants: 1, live: true },
	{ segments: 'cmaf', variants: 1, live: false },
	{ segments: 'cmaf', variants: 2, live: false },
	{ segments: 'cmaf', variants: 1, live: true },
] as const;

describe('a timed item lands in the segment whose window contains it', () => {
	test.each(CASES)(
		'$segments, $variants variant(s), live=$live',
		async (options) => {
			// First run places nothing: its cuts are where the probes go, so a probe can sit exactly on a
			// boundary rather than near one. Predicting the cuts instead would test the prediction.
			const dry = await write({ ...options, probes: [] });
			const reference = [...dry.playlists.values()][0]!;
			expect(reference.length).toBeGreaterThan(2);

			const cuts = windowsOf(reference);
			const probes: { time: number; label: string }[] = [];
			for (const [index, window] of cuts.entries()) {
				// On the cut, a millisecond past it, and halfway through the segment it opens
				probes.push({ time: window.start, label: `cut-${index}` });
				probes.push({ time: window.start + 0.001, label: `past-${index}` });
				probes.push({
					time: window.start + (Number.isFinite(window.end) ? window.end - window.start : 0.5) / 2,
					label: `mid-${index}`,
				});
			}

			const run = await write({ ...options, probes });
			expect(run.playlists.size).toBe(options.variants);

			for (const [path, segments] of run.playlists) {
				const windows = windowsOf(segments);

				// The playlist has to describe the same timeline the media is on: a player sums EXTINF
				// to decide where a segment begins, and an item placed against a different reckoning of
				// that start lands in a segment the player will not look in. Checked per segment rather
				// than only in total, since a drift that cancels out still misplaces everything between.
				let announced = segments[0]!.mediaStart;
				for (const [index, segment] of segments.entries()) {
					expect(
						announced,
						`${path}: segment ${index} is announced at ${announced}s but its media starts at`
						+ ` ${segment.mediaStart}s`,
					).toBeCloseTo(segment.mediaStart, 3);
					announced += segment.duration;
				}

				// Every probe is carried, exactly once, by this variant - a cue consumed by the first
				// playlist would leave the others without it
				const placed = new Map<string, number>();
				for (const [index, segment] of segments.entries()) {
					for (const label of segment.labels) {
						expect(placed.has(label), `${path}: ${label} appears twice`).toBe(false);
						placed.set(label, index);
					}
				}

				for (const probe of probes) {
					const index = placed.get(probe.label);
					expect(index, `${path}: ${probe.label} at ${probe.time}s was never written`)
						.toBeDefined();

					const window = windows[index!]!;
					expect(
						probe.time >= window.start && probe.time < window.end,
						`${path}: ${probe.label} at ${probe.time}s landed in segment ${index}`
						+ ` [${window.start}, ${window.end}), which does not contain it`,
					).toBe(true);
				}
			}
		},
		300_000,
	);
});

// A live playlist drops its oldest segments, and the break a `#EXT-X-CUE-OUT-CONT` reports is open in
// an earlier one. Walking back over what the playlist still holds loses that break the moment the
// segment that opened it falls out of the window, so the state is settled when a segment is appended
// and travels with it. The window here is deliberately shorter than the break.
describe('an ad break outlives the segment that opened it', () => {
	test.each(['mpeg-ts', 'cmaf'] as const)('%s, live, with eviction', async (segmentFormat) => {
		using input = new Input({ source: new FilePathSource(SOURCE), formats: ALL_FORMATS });
		const track = (await input.getPrimaryVideoTrack())!;
		const config = (await track.getDecoderConfig())!;
		const packets: EncodedPacket[] = [];
		for await (const packet of new EncodedPacketSink(track).packets()) {
			packets.push(packet);
		}

		const texts = new Map<string, BufferTarget>();
		const output = new Output({
			format: new HlsOutputFormat({
				segmentFormat: segmentFormat === 'cmaf'
					? new CmafOutputFormat()
					: new MpegTsOutputFormat({ scte35Pid: 0x1f00 }),
				targetDuration: TARGET_DURATION,
				live: true,
				maxLiveSegmentCount: 2,
				adMarkers: 'elemental',
			}),
			target: new PathedTarget('index.m3u8', (request) => {
				const target = new BufferTarget();
				if (request.path.endsWith('.m3u8')) {
					texts.set(request.path, target);
				}
				return target;
			}),
		});

		const source = new EncodedVideoPacketSource('avc');
		output.addVideoTrack(source);
		await output.start();

		// Opens a break long enough that it is still running once the opening segment has been evicted
		addScte35Section(output, spliceNull(), { outOfNetwork: true, breakDuration: 10 });

		for (const packet of packets) {
			await source.add(packet, { decoderConfig: config });
		}
		await output.finalize();

		const text = [...texts.values()]
			.map(target => new TextDecoder().decode(target.buffer!))
			.find(body => body.includes('#EXTINF:'))!;
		expect(text).toBeDefined();

		// The opening CUE-OUT is gone with its segment, which is exactly the case that used to lose the
		// break: what remains has to say how far into it the viewer is
		expect(text).not.toContain('#EXT-X-CUE-OUT:');
		expect(text).toContain('#EXT-X-CUE-OUT-CONT:');
	}, 300_000);
});

// Every time above is answered against the timeline `mediaTimestampBase` puts the media on. A
// `timestampOffset` stated on the segment format moved the packets off that timeline and nothing else:
// the playlist went on dating segments from 10 while their PES ran from 15, so a cue stated at 10.5
// named media five seconds from where it sat.
// Zero is the exception, and not a cosmetic one: the pipeline states it itself, so a caller who wrote
// the default out longhand is asking for what they already have.
describe('a timestampOffset on a segmented output\'s segment format', () => {
	const publish = async (timestampOffset: number) => {
		using input = new Input({ source: new FilePathSource(SOURCE), formats: ALL_FORMATS });

		const segments: Uint8Array[] = [];
		const output = new Output({
			format: new HlsOutputFormat<BufferTarget>({
				segmentFormat: new MpegTsOutputFormat({ timestampOffset }),
				targetDuration: TARGET_DURATION,
				onSegment: target => void segments.push(new Uint8Array(target.buffer!)),
			}),
			target: new PathedTarget('stream.m3u8', () => new BufferTarget()),
		});

		const conversion = await Conversion.init({ input, output, audio: { discard: true } });
		await conversion.execute();

		return segments;
	};

	test('a shift is refused, naming the knob that works', async () => {
		await expect(publish(5))
			.rejects.toThrow(/timestampOffset 5 cannot be set on a segmented output's segmentFormat/);
	}, 300_000);

	test('zero is accepted, since that is what the pipeline states anyway', async () => {
		const segments = await publish(0);
		expect(segments.length).toBeGreaterThan(1);

		// On `mediaTimestampBase`'s timeline rather than at zero, which is the whole point of accepting it
		const first = rawPesTimestamps(segments[0]!).map(x => (x.dts ?? x.pts) / 90_000);
		expect(Math.min(...first)).toBeGreaterThan(9);
	}, 300_000);
});

// The three questions above are one question asked of three clocks: the cue's own, the media's, and
// the program's. A non-integer `mediaTimestampBase` separates them by a value no clock can state
// exactly, which is where they came apart.
describe('one timeline across the three clocks', () => {
	const SCTE35_PID = 500;
	const CUE_PID = 502;

	/** A `time_signal` section stating `spliceTicks` on the 90 kHz clock the stream itself runs on. */
	const timeSignal = (spliceTicks: number) => {
		const command = new Uint8Array([
			0x80 | 0x7e,
			(spliceTicks >>> 24) & 0xff, (spliceTicks >>> 16) & 0xff, (spliceTicks >>> 8) & 0xff, spliceTicks & 0xff,
		]);
		const body = [
			0x00, 0x00, 0, 0, 0, 0, 0x00, 0x0f, 0xf0 | ((command.length >> 8) & 0x0f), command.length & 0xff,
			0x06, ...command, 0x00, 0x00,
		];
		const length = body.length + 4;
		const head = new Uint8Array([0xfc, 0x30 | ((length >> 8) & 0x0f), length & 0xff, ...body]);
		const out = new Uint8Array(head.length + 4);
		out.set(head);
		new DataView(out.buffer).setUint32(out.length - 4, crc32Mpeg(head));
		return out;
	};

	const publish = async (base: number, at: number | null) => {
		using input = new Input({ source: new FilePathSource(SOURCE), formats: ALL_FORMATS });
		const track = (await input.getPrimaryVideoTrack())!;
		const config = (await track.getDecoderConfig())!;

		const files = new Map<string, BufferTarget>();
		const output = new Output({
			format: new HlsOutputFormat({
				segmentFormat: new MpegTsOutputFormat({ scte35Pid: SCTE35_PID, timedMetadataPid: CUE_PID }),
				mediaTimestampBase: base,
				targetDuration: 2,
			}),
			target: new PathedTarget('stream.m3u8', ({ path }) => files.set(path, new BufferTarget()).get(path)!),
		});
		const source = new EncodedVideoPacketSource('avc');
		output.addVideoTrack(source);
		const cues = new SubtitleCueSource('webvtt');
		output.addSubtitleTrack(cues);
		await output.start();

		if (at !== null) {
			// The section states the stream's own clock, the tag states the timeline it is added beside:
			// the same instant, named the way each of the two contracts names it.
			addScte35Section(output, timeSignal(Math.round((base + at) * 90_000)), { outOfNetwork: true });
			addId3Metadata(output, { time: at, data: id3Tag('at the cut') });
		}
		void cues.add({ timestamp: 1, duration: 1, text: 'a cue' });

		let first = true;
		for await (const packet of new EncodedPacketSink(track).packets()) {
			await source.add(packet, first ? { decoderConfig: config } : undefined);
			first = false;
		}
		source.close();
		cues.close();
		await output.finalize();

		const segments = [...files].filter(([path]) => path.endsWith('.ts'));
		const holding = (has: (bytes: Uint8Array) => boolean) =>
			segments.filter(([, target]) => has(new Uint8Array(target.buffer!))).map(([path]) => path);

		return {
			segments,
			sectionIn: holding(bytes => readScte35Sections(bytes).length > 0),
			tagIn: holding(bytes => readPrivatePesPayloads(bytes, CUE_PID).length > 0),
			vtt: [...files].filter(([path]) => path.endsWith('.vtt')).map(([, t]) => new TextDecoder()
				.decode(t.buffer!)),
			cuts: (() => {
				const media = [...files].find(([path]) => path.includes('2') && path.endsWith('.m3u8'));
				const out: number[] = [];
				let running = 0;
				for (const line of new TextDecoder().decode(media![1].buffer!).split('\n')) {
					const match = /^#EXTINF:([0-9.]+)/.exec(line);
					if (match) {
						out.push(running);
						running += Number(match[1]);
					}
				}
				return out;
			})(),
		};
	};

	// 0.28 and 0.56 are not arbitrary: at those bases a window's edge and the section's own 90 kHz
	// round trip land on either side of the same instant, so the comparison decided a segment on the
	// last bit of a float. 938 of ~16000 (base, cut) pairs put the section in the wrong segment.
	test.each([10, 0.28, 0.56])('a section and a tag at the same cut share a segment, base %s', async (
		base: number,
	) => {
		const cuts = (await publish(base, null)).cuts;
		expect(cuts.length, 'no cuts to place anything on').toBeGreaterThan(2);

		for (const cut of cuts.slice(1)) {
			const placed = await publish(base, cut);
			expect(placed.sectionIn, `base ${base}, cut ${cut}`).toEqual(placed.tagIn);
			expect(placed.sectionIn).toHaveLength(1);
		}
	}, 300_000);

	test.each([10, 0.28])('X-TIMESTAMP-MAP states the media\'s own clock, not the cues\', base %s', async (
		base: number,
	) => {
		const published = await publish(base, null);
		const first = published.vtt[0]!;

		const map = /X-TIMESTAMP-MAP=LOCAL:([0-9:.]+),MPEGTS:(\d+)/.exec(first);
		expect(map, first.split('\n')[1]).not.toBeNull();

		// Against the media rather than against `base`: what a player computes from this tag is
		// MPEGTS/90000 - LOCAL, and that has to be the distance to the stream the captions sit beside.
		const firstSegment = new Uint8Array(published.segments[0]![1].buffer!);
		// Presentation, not decode: the map anchors a cue's display time, and the first frame of an
		// open GOP decodes before it presents.
		const mediaStart = Math.min(...rawPesTimestamps(firstSegment).map(x => x.pts / 90_000));
		expect(Number(map![2]) / 90_000).toBeCloseTo(mediaStart, 2);
		expect(map![1]).toBe('00:00:00.000');
	}, 300_000);

	// Every cut, not one: the section only precedes the media where it opens a segment, so a single
	// probe tests whichever segment it happens to land in. Pointed at the second cut this passed with
	// the fix reverted.
	/** Every PCR in the order it appears, in seconds. */
	const pcrsOf = (bytes: Uint8Array) => {
		const out: { packet: number; seconds: number }[] = [];
		for (let at = 0; at + 188 <= bytes.byteLength; at += 188) {
			const control = (bytes[at + 3]! >> 4) & 0x3;
			if ((control === 2 || control === 3) && bytes[at + 4]! >= 7 && (bytes[at + 5]! & 0x10)) {
				const base = bytes[at + 6]! * 2 ** 25 + bytes[at + 7]! * 2 ** 17 + bytes[at + 8]! * 2 ** 9
					+ bytes[at + 9]! * 2 + ((bytes[at + 10]! >> 7) & 0x1);
				const extension = ((bytes[at + 10]! & 0x1) << 8) | bytes[at + 11]!;
				out.push({ packet: at / 188, seconds: (base * 300 + extension) / 27_000_000 });
			}
		}
		return out;
	};

	// Strictly increasing inside a segment, which is stricter than conformance on purpose: the PES that
	// followed the backwards step carries `discontinuity_indicator`, so 2.4.3.5 permitted it. What it
	// cost was a time base, changed mid-stream because a tag was present. A clock synthesised to
	// precede that tag was stamped from the next queued packet - the current one having already left
	// the queue - so it landed one frame ahead of the PES that followed it with its own. Stamping it at
	// that PES's own value instead puts two PCRs at one instant, and the rate between two PCRs is the
	// bytes between them over the time between them.
	test.each([0, 2, 4])('the clock never goes backwards or stands still, tag at %s', async (at: number) => {
		const published = await publish(10, at);
		let checked = 0;

		for (const [path, target] of published.segments) {
			const list = pcrsOf(new Uint8Array(target.buffer!));
			expect(list.length, `${path} states no PCR`).toBeGreaterThan(0);

			for (let i = 1; i < list.length; i++) {
				expect(
					list[i]!.seconds - list[i - 1]!.seconds,
					`${path}: PCR ${list[i - 1]!.seconds.toFixed(3)}@${list[i - 1]!.packet} then `
					+ `${list[i]!.seconds.toFixed(3)}@${list[i]!.packet}`,
				).toBeGreaterThan(0);
				checked++;
			}
		}

		expect(checked, 'no PCR pair to compare').toBeGreaterThan(2);
	}, 300_000);

	// 13818-1 2.4.2.7 bounds the wait at one second (ten for 14496 and 23008-2), so a payload whose last
	// byte arrives after its own PTS is one a decoder is already past. The video in the same segment is
	// the control: it has to come out early, or the model is condemning everything rather than measuring.
	test.each([0, 2, 4])('a tag\'s last byte arrives by its PTS, tag at %s', async (at: number) => {
		const published = await publish(10, at);
		let measured = 0;

		for (const [path, target] of published.segments) {
			const bytes = new Uint8Array(target.buffer!);
			const arrival = arrivalModel(bytes);

			const tags = pesSpans(bytes, CUE_PID).filter(pes => !Number.isNaN(pes.pts));
			if (tags.length === 0) {
				continue;
			}

			const video = pesSpans(bytes, 256)
				.map(pes => (arrival(pes.end) ?? NaN) - pes.pts)
				.filter(late => !Number.isNaN(late));
			expect(video.length, `${path} carries no video to control against`).toBeGreaterThan(5);
			expect(Math.max(...video), `${path}: the control is late, so the model is wrong`)
				.toBeLessThan(0);

			for (const tag of tags) {
				const at = arrival(tag.end);
				expect(at, `${path}: no arrival time for the tag`).not.toBeNull();
				const message = `${path}: tag PTS ${tag.pts.toFixed(3)}, last byte arrives ${at!.toFixed(3)}`;
				expect(at! - tag.pts, message).toBeLessThanOrEqual(0);
				measured++;
			}
		}

		expect(measured, 'no tag was measured').toBeGreaterThan(0);
	}, 300_000);

	test('no payload precedes the program\'s first clock', async () => {
		const cuts = (await publish(10, null)).cuts;
		const segments = (await Promise.all(cuts.slice(1).map(cut => publish(10, cut))))
			.flatMap(published => published.segments);
		expect(segments.length).toBeGreaterThan(2);

		for (const [path, target] of segments) {
			const bytes = new Uint8Array(target.buffer!);
			let sawPcr = false;

			for (let at = 0; at + 188 <= bytes.byteLength; at += 188) {
				const pid = ((bytes[at + 1]! & 0x1f) << 8) | bytes[at + 2]!;
				const control = (bytes[at + 3]! >> 4) & 0x3;
				if ((control === 2 || control === 3) && bytes[at + 4]! >= 7 && (bytes[at + 5]! & 0x10)) {
					sawPcr = true;
				}

				// A cue section and an ID3 PES are both written between the tables and the first media
				// packet, and a byte written before any PCR has no arrival time at all (13818-1 2.4.2.3).
				if ((bytes[at + 1]! & 0x40) && (pid === SCTE35_PID || pid === CUE_PID)) {
					expect(sawPcr, `${path}: byte ${at} opens PID ${pid} before any PCR`).toBe(true);
				}
			}
		}
	}, 300_000);
});

// A cue section past the end of the media has been named since it was first reported. A tag and a
// private payload in the same position were dropped in total silence, which is the one outcome worse
// than a late one: nothing distinguishes an event that never went out from one a receiver ignored.
test('an ID3 tag past the end of the media is named, not dropped in silence', async () => {
	const warnings: string[] = [];
	const off = Logging.on('warn', args => void warnings.push(args.join(' ')));

	try {
		using input = new Input({ source: new FilePathSource(SOURCE), formats: ALL_FORMATS });
		const track = (await input.getPrimaryVideoTrack())!;
		const config = (await track.getDecoderConfig())!;

		const output = new Output({
			format: new HlsOutputFormat<BufferTarget>({
				segmentFormat: new MpegTsOutputFormat({ timedMetadataPid: ID3_PID }),
				targetDuration: TARGET_DURATION,
			}),
			target: new PathedTarget('stream.m3u8', () => new BufferTarget()),
		});
		const source = new EncodedVideoPacketSource('avc');
		output.addVideoTrack(source);
		await output.start();
		addId3Metadata(output, { time: 14215.8, data: id3Tag('past the end') });

		let first = true;
		for await (const packet of new EncodedPacketSink(track).packets()) {
			await source.add(packet, first ? { decoderConfig: config } : undefined);
			first = false;
		}
		source.close();
		await output.finalize();
	} finally {
		off();
	}

	expect(warnings.join('\n')).toMatch(/1 ID3 tag\(s\) were never written/);
	expect(warnings.join('\n')).toContain('14215.8');
});
