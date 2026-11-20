/*!
 * Copyright (c) 2026-present, Vanilagy and contributors
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { AUDIO_CODECS, inferCodecFromCodecString, VIDEO_CODECS } from './codec';
import { TAG_WMPACEINFO } from './hls/hls-misc';
import { dashContentProtectionSpecs, hlsKeysOf } from './manifest-protection';
import type { DrmSystem } from './manifest-protection';
import type { ProtectionScheme } from './crypto/subsample-generator';
import { resolveURL } from './dash/dash-misc';
import type { DashRational } from './dash/dash-misc';
import type {
	ContentProtection,
	DashDescriptor,
	Mpd,
	MpdAdaptationSet,
	MpdBaseURL,
	MpdRepresentation,
	SegmentBase,
	SegmentList,
	SegmentTemplate,
} from './dash/dash-mpd-parser';
import { TRANSFER_FUNCTION_HLG, TRANSFER_FUNCTION_PQ } from './dash/dash-mpd-utils';
import { parseChannelCount } from './hls/hls-playlist-parser';
import type {
	HlsIFrameStream,
	HlsKey,
	HlsMap,
	HlsMasterPlaylist,
	HlsMediaPlaylistAst,
	HlsMediaRendition,
	HlsVariant,
} from './hls/hls-playlist-parser';
import { bytesToHexString, popcount } from './misc';
import { variantFromSchemeIdUri, WM_PACE_INFO_SCHEME_ID_URI } from './watermarking/wm-signalling';
import type { Manifest, ManifestTransform } from './manifest';

/** Map that returns the original array reference when no element changed. */
const mapShared = <T>(items: T[], fn: (item: T) => T): T[] => {
	let changed = false;
	const out = items.map((item) => {
		const next = fn(item);
		if (next !== item) {
			changed = true;
		}
		return next;
	});
	return changed ? out : items;
};

/** Filter that returns the original array reference when nothing was removed. */
const filterShared = <T>(items: T[], keep: (item: T) => boolean): T[] => {
	const out = items.filter(keep);
	return out.length === items.length ? items : out;
};

/**
 * Video dynamic range: standard, or one of the two HDR transfer functions.
 *
 * @group Manifest
 * @public
 */
export type VideoRange = 'SDR' | 'HLG' | 'PQ';

/**
 * A read-only, cross-format view of one selectable rendition (a DASH Representation or an HLS
 * variant), so a filter predicate can be written once against both formats.
 *
 * @group Manifest
 * @public
 */
export type Rendition = {
	/** Track kind. */
	kind: 'video' | 'audio' | 'text' | 'other';
	/** Full `codecs` string (e.g. `avc1.640028,mp4a.40.2`), or `null`. */
	codecs: string | null;
	/** Width in pixels (video), or `null`. */
	width: number | null;
	/** Height in pixels (video), or `null`. */
	height: number | null;
	/** Peak bitrate in bits/second, or `null`. */
	bandwidth: number | null;
	/** Frames per second, or `null`. */
	frameRate: number | null;
	/** Audio channel count, or `null`. */
	channels: number | null;
	/** Audio sample rate in Hz, or `null`. */
	sampleRate: number | null;
	/** BCP-47 language, or `null`. */
	language: string | null;
	/** Video dynamic range, or `null` when unsignaled. */
	videoRange: VideoRange | null;
};

/**
 * Keep-predicate for {@link filterRenditions}: returns `true` to keep a {@link Rendition}.
 *
 * @group Manifest
 * @public
 */
export type RenditionPredicate = (rendition: Rendition) => boolean;

const contentKind = (contentType: MpdAdaptationSet['contentType']): Rendition['kind'] => {
	if (contentType === 'video') {
		return 'video';
	}
	if (contentType === 'audio') {
		return 'audio';
	}
	if (contentType === 'text') {
		return 'text';
	}
	return 'other';
};

const rationalToFps = (rational: DashRational | null): number | null =>
	rational === null ? null : rational.numerator / rational.denominator;

/** CICP ChannelConfiguration index → channel count (ISO/IEC 23001-8 Table 8). */
const CICP_CHANNEL_COUNT: Record<number, number> = {
	1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 8,
	9: 3, 10: 4, 11: 7, 12: 8, 13: 24, 14: 8, 15: 12, 16: 10, 17: 12, 18: 14, 19: 12, 20: 14,
};

/** Schemes whose `@value` is a hex channel mask (Dolby / DTS-UHD) rather than a count or index. */
const HEX_MASK_CHANNEL_SCHEME = /dolby\.com.*channel_configuration|dts\.com,2018/i;

/** Resolve one `<AudioChannelConfiguration>` descriptor to a channel count, per its scheme. */
const channelCountFromConfig = (config: { schemeIdUri: string; value: string }): number | null => {
	if (config.schemeIdUri.includes('cicp:ChannelConfiguration')) {
		return CICP_CHANNEL_COUNT[Number.parseInt(config.value, 10)] ?? null;
	}
	if (HEX_MASK_CHANNEL_SCHEME.test(config.schemeIdUri)) {
		const mask = Number.parseInt(config.value, 16);
		return Number.isNaN(mask) ? null : popcount(mask);
	}
	const count = Number.parseInt(config.value, 10);
	return Number.isNaN(count) ? null : count;
};

const resolveChannelCount = (configs: { schemeIdUri: string; value: string }[]): number | null => {
	for (const config of configs) {
		const count = channelCountFromConfig(config);
		if (count !== null) {
			return count;
		}
	}
	return null;
};

/** The CICP `TransferCharacteristics` value from the first such descriptor that carries one. */
const transferCharacteristics = (descriptors: DashDescriptor[]): number | null => {
	for (const descriptor of descriptors) {
		if (descriptor.value !== null && descriptor.schemeIdUri.includes('cicp:TransferCharacteristics')) {
			return Number.parseInt(descriptor.value, 10);
		}
	}
	return null;
};

/** Derive dynamic range from a DASH representation's (else its set's) CICP transfer characteristics. */
const dashVideoRange = (rep: MpdRepresentation, set: MpdAdaptationSet): VideoRange | null => {
	const value = transferCharacteristics(rep.essentialProperties)
		?? transferCharacteristics(rep.supplementalProperties)
		?? transferCharacteristics(set.essentialProperties)
		?? transferCharacteristics(set.supplementalProperties);
	if (value === TRANSFER_FUNCTION_PQ) {
		return 'PQ';
	}
	if (value === TRANSFER_FUNCTION_HLG) {
		return 'HLG';
	}
	return value === null ? null : 'SDR';
};

/** Normalize an HLS `VIDEO-RANGE` token to the {@link VideoRange} vocabulary. */
const normalizeVideoRange = (raw: string | null): VideoRange | null => {
	const upper = raw?.toUpperCase();
	if (upper === 'PQ' || upper === 'HLG' || upper === 'SDR') {
		return upper;
	}
	return null;
};

const dashRendition = (rep: MpdRepresentation, set: MpdAdaptationSet): Rendition => {
	const codecs = rep.codecs ?? set.codecs;
	return {
		// `@contentType` and `@mimeType` are both optional, and the parser already resolves one from the
		// other; with neither, `@codecs` is what names the kind.
		kind: set.contentType !== null || codecs === null
			? contentKind(set.contentType)
			: codecsKind(codecs) ?? 'other',
		codecs,
		width: rep.width ?? set.width,
		height: rep.height ?? set.height,
		bandwidth: rep.bandwidth,
		frameRate: rationalToFps(rep.frameRate ?? set.frameRate),
		channels: resolveChannelCount(rep.audioChannelConfigurations)
			?? resolveChannelCount(set.audioChannelConfigurations),
		sampleRate: rep.audioSamplingRate ?? set.audioSamplingRate,
		language: set.lang,
		videoRange: dashVideoRange(rep, set),
	};
};

const classifyCodecEntry = (entry: string): Rendition['kind'] | null => {
	const codec = inferCodecFromCodecString(entry);
	if (codec === null) {
		return entry.toLowerCase() === 'wvtt' ? 'text' : null; // WebVTT's HLS fourcc, which is not a codec string
	}
	if ((VIDEO_CODECS as readonly string[]).includes(codec)) {
		return 'video';
	}
	return (AUDIO_CODECS as readonly string[]).includes(codec) ? 'audio' : 'text';
};

/** One `CODECS` entry and the track kind it names, `null` for a fourcc we do not know. */
type CodecEntry = { entry: string; kind: Rendition['kind'] | null };

// Capped because the keys are a parsed manifest's strings, so the input chooses them.
const CODECS_CACHE_CAP = 512;
const codecsCache = new Map<string, readonly CodecEntry[]>();

/** A `CODECS` list split into its entries, each with its kind. */
const parseCodecs = (codecs: string): readonly CodecEntry[] => {
	const cached = codecsCache.get(codecs);
	if (cached !== undefined) {
		return cached;
	}
	const parsed = codecs.split(',').map((raw) => {
		const entry = raw.trim();
		return { entry, kind: classifyCodecEntry(entry) };
	});
	if (codecsCache.size < CODECS_CACHE_CAP) {
		codecsCache.set(codecs, parsed);
	}
	return parsed;
};

/** Kind a `CODECS` list names, video outranking audio and audio outranking text. */
const codecsKind = (codecs: string): Rendition['kind'] | null => {
	let found: Rendition['kind'] | null = null;
	for (const { kind } of parseCodecs(codecs)) {
		if (kind === 'video') {
			return 'video';
		}
		if (kind === 'audio') {
			found = 'audio';
		} else if (kind === 'text' && found === null) {
			found = 'text';
		}
	}
	return found;
};

/** Track kind of a variant: `audio` only when it names an audio codec, no video one, and no `RESOLUTION`. */
const variantKind = (variant: HlsVariant): Rendition['kind'] => {
	if (variant.codecs === null || variant.resolution !== null) {
		return 'video';
	}
	return codecsKind(variant.codecs) === 'audio' ? 'audio' : 'video';
};

/** The group-ref field by which a variant names a rendition of each `EXT-X-MEDIA` type. */
const MEDIA_GROUP_REF = {
	'AUDIO': 'audioGroup',
	'VIDEO': 'videoGroup',
	'SUBTITLES': 'subtitlesGroup',
	'CLOSED-CAPTIONS': 'closedCaptionsGroup',
} as const satisfies Record<HlsMediaRendition['type'], keyof HlsVariant>;

const MEDIA_GROUP_REFS = Object.entries(MEDIA_GROUP_REF) as [
	HlsMediaRendition['type'], typeof MEDIA_GROUP_REF[HlsMediaRendition['type']],
][];

/** Keys {@link MediaCodecIndex} by the field a variant names the group in, since one id can serve two types. */
const groupKey = (field: string, groupId: string) => `${field}:${groupId}`;

/** What {@link mediaCodecs} reads: codec entries per `#EXT-X-MEDIA` group, built in one pass. */
type MediaCodecIndex = Map<string, Set<string>>;

/** Codec entries each `#EXT-X-MEDIA` group is attributed, by the variants naming it, in one pass. */
const indexMediaCodecs = (variants: HlsVariant[]): MediaCodecIndex => {
	const index: MediaCodecIndex = new Map();
	for (const variant of variants) {
		if (variant.codecs === null) {
			continue;
		}
		const parsed = parseCodecs(variant.codecs);
		for (const [type, field] of MEDIA_GROUP_REFS) {
			const group = variant[field];
			if (group === null) {
				continue;
			}
			const kind = MEDIA_KIND[type];
			let entries: Set<string> | undefined;
			for (const codec of parsed) {
				if (codec.kind !== kind) {
					continue;
				}
				entries ??= index.get(groupKey(field, group));
				if (entries === undefined) {
					entries = new Set();
					index.set(groupKey(field, group), entries);
				}
				entries.add(codec.entry);
			}
		}
	}
	return index;
};

const mediaCodecs = (media: HlsMediaRendition, index: MediaCodecIndex): string | null => {
	const entries = index.get(groupKey(MEDIA_GROUP_REF[media.type], media.groupId));
	return entries === undefined || entries.size === 0 ? null : [...entries].join(',');
};

const variantRendition = (variant: HlsVariant): Rendition => ({
	kind: variantKind(variant),
	codecs: variant.codecs,
	width: variant.resolution?.width ?? null,
	height: variant.resolution?.height ?? null,
	bandwidth: variant.bandwidth,
	frameRate: variant.frameRate,
	channels: parseChannelCount(variant.channels), // CHANNELS="6/JOC" → 6
	sampleRate: null,
	language: null, // language is on the audio media group, not the variant
	videoRange: normalizeVideoRange(variant.videoRange),
});

const iFrameRendition = (stream: HlsIFrameStream): Rendition => ({
	kind: 'video',
	codecs: stream.codecs,
	width: stream.resolution?.width ?? null,
	height: stream.resolution?.height ?? null,
	bandwidth: stream.bandwidth,
	frameRate: null,
	channels: null,
	sampleRate: null,
	language: null,
	videoRange: null,
});

const MEDIA_KIND: Record<HlsMediaRendition['type'], Rendition['kind']> = {
	'AUDIO': 'audio',
	'VIDEO': 'video',
	'SUBTITLES': 'text',
	'CLOSED-CAPTIONS': 'other',
};

const mediaRendition = (media: HlsMediaRendition, index: () => MediaCodecIndex): Rendition => ({
	kind: MEDIA_KIND[media.type],
	// A getter so that only a predicate reading a codec pays for the pass over the variants.
	get codecs() {
		return mediaCodecs(media, index());
	},
	width: media.resolution?.width ?? null,
	height: media.resolution?.height ?? null,
	bandwidth: null,
	frameRate: null,
	channels: parseChannelCount(media.channels), // CHANNELS="6" → 6
	sampleRate: media.sampleRate,
	language: media.language,
	videoRange: null,
});

const filterMpd = (mpd: Mpd, keep: RenditionPredicate): Mpd => {
	const periods = mapShared(mpd.periods, (period) => {
		const adaptationSets = filterShared(
			mapShared(period.adaptationSets, (set) => {
				const representations = filterShared(set.representations, rep => keep(dashRendition(rep, set)));
				return representations === set.representations ? set : { ...set, representations };
			}),
			set => set.representations.length > 0,
		);
		return adaptationSets === period.adaptationSets ? period : { ...period, adaptationSets };
	});
	return periods === mpd.periods ? mpd : { ...mpd, periods };
};

/** A `CODECS` list with its subtitle entries dropped; the same string back when it stated none. */
const withoutSubtitleCodecs = (codecs: string | null): string | null => {
	if (codecs === null) {
		return null;
	}
	const parsed = parseCodecs(codecs);
	const kept = parsed.filter(codec => codec.kind !== 'text');
	return kept.length === parsed.length ? codecs : kept.map(codec => codec.entry).join(',');
};

const dangling = (group: string | null, groups: Set<string>) => group !== null && !groups.has(group);

/** Whether the audio and video groups a variant names both survived. */
const keepsItsGroups = (variant: HlsVariant, groups: Set<string>): boolean =>
	!dangling(variant.audioGroup, groups) && !dangling(variant.videoGroup, groups);

/** Clears a dangling `SUBTITLES` ref, and the subtitle codec the variant stated for it. */
const pruneSubtitlesGroup = (variant: HlsVariant, groups: Set<string>): HlsVariant => {
	if (!dangling(variant.subtitlesGroup, groups)) {
		return variant;
	}
	return { ...variant, subtitlesGroup: null, codecs: withoutSubtitleCodecs(variant.codecs) };
};

const filterMaster = (playlist: HlsMasterPlaylist, keep: RenditionPredicate): HlsMasterPlaylist => {
	let index: MediaCodecIndex | null = null;
	const indexOnce = () => (index ??= indexMediaCodecs(playlist.variants));
	const media = filterShared(playlist.media, rendition => keep(mediaRendition(rendition, indexOnce)));
	const iFrameStreams = filterShared(playlist.iFrameStreams, stream => keep(iFrameRendition(stream)));
	let variants = filterShared(playlist.variants, variant => keep(variantRendition(variant)));
	if (media !== playlist.media) {
		const groups = new Set(media.map(rendition => rendition.groupId));
		variants = filterShared(variants, variant => keepsItsGroups(variant, groups));
		variants = mapShared(variants, variant => pruneSubtitlesGroup(variant, groups));
	}
	if (variants === playlist.variants && iFrameStreams === playlist.iFrameStreams && media === playlist.media) {
		return playlist;
	}
	return { ...playlist, variants, iFrameStreams, media };
};

/**
 * Keep only the renditions satisfying `keep`, across either format. DASH Representations are
 * filtered by their effective properties (own value, else the AdaptationSet's) and sets left
 * empty are pruned; an HLS master's variants and I-frame streams are filtered; an HLS media
 * playlist has no renditions and is returned unchanged. This is the core the quality atoms
 * ({@link dropCodecs}, {@link capResolution}, {@link filterBitrate}, …) compose.
 *
 * @group Manifest
 * @public
 */
export const filterRenditions = (keep: RenditionPredicate): ManifestTransform => (manifest) => {
	if (manifest.format === 'dash') {
		const mpd = filterMpd(manifest.mpd, keep);
		return mpd === manifest.mpd ? manifest : { format: 'dash', mpd };
	}
	if (manifest.playlist.kind === 'master') {
		const playlist = filterMaster(manifest.playlist, keep);
		return playlist === manifest.playlist ? manifest : { format: 'hls', playlist };
	}
	return manifest;
};

// A bare fourcc matches the entry's leading fourcc; anything carrying a dot must equal the whole entry,
// which separates AAC-LC (`mp4a.40.2`) from both HE-AAC profiles (`mp4a.40.5`, `mp4a.40.29`) — all `mp4a`.
const codecsInclude = (codecs: string | null, wanted: Set<string>): boolean => {
	if (codecs === null) {
		return false;
	}

	return codecs.split(',').some((raw) => {
		const entry = raw.trim().toLowerCase();
		if (wanted.has(entry.split('.')[0]!)) {
			return true;
		}
		return wanted.has(entry);
	});
};

/**
 * Drop every rendition whose codec matches one of `fourccs` (e.g. `['hev1', 'hvc1']` to keep an
 * AVC-only ladder). A bare fourcc matches any profile of it; a value carrying a dot (`'mp4a.40.5'`)
 * matches that exact codec string and nothing else. Matching is per-entry, so a muxed HLS variant `CODECS="avc1,mp4a"`
 * is dropped if *either* entry matches.
 *
 * @param kind - Only weigh renditions of this kind; every other kind passes through untouched. Without
 * it a muxed variant can be dropped by an entry you meant for one track type only.
 * @group Manifest
 * @public
 */
export const dropCodecs = (fourccs: string[], kind?: Rendition['kind']): ManifestTransform => {
	const wanted = new Set(fourccs.map(c => c.toLowerCase()));
	return filterRenditions(rendition =>
		outOfScope(rendition, kind) || !codecsInclude(rendition.codecs, wanted),
	);
};

/**
 * Keep only renditions whose codec matches one of `fourccs` (e.g. `['avc1', 'mp4a']` for an
 * H.264/AAC-only ladder). A bare fourcc matches any profile of it; a value carrying a dot
 * (`'mp4a.40.2'`) matches that exact codec string, so asking for AAC-LC does not also keep
 * `'mp4a.40.29'` (HE-AAC v2).
 * Renditions with no codec info (subtitles) are kept.
 *
 * @param kind - Only weigh renditions of this kind; every other kind passes through untouched. State
 * it whenever the list names one track type: `keepCodecs(['mp4a.40.2'])` drops every video rendition,
 * since no video codec appears in an audio list, while `keepCodecs(['mp4a.40.2'], 'audio')` does not.
 * @group Manifest
 * @public
 */
export const keepCodecs = (fourccs: string[], kind?: Rendition['kind']): ManifestTransform => {
	const wanted = new Set(fourccs.map(c => c.toLowerCase()));
	return filterRenditions(rendition =>
		outOfScope(rendition, kind) || rendition.codecs === null || codecsInclude(rendition.codecs, wanted),
	);
};

/** An inclusive `[min, max]` numeric bound; omit a side to leave it open. @group Manifest @public */
export type RangeFilter = {
	/** Lower bound (inclusive), or open below when omitted. */
	min?: number;
	/** Upper bound (inclusive), or open above when omitted. */
	max?: number;
	/**
	 * Only weigh renditions of this kind; every other kind passes through untouched. Without it the bound
	 * applies to every kind, so a video floor would also drop audio renditions whose bitrate sits below it.
	 */
	kind?: Rendition['kind'];
};

/** A resolution bound in pixels; omit a side to leave it open. @group Manifest @public */
export type ResolutionCap = {
	/** Maximum width in pixels, or unbounded when omitted. */
	maxWidth?: number;
	/** Maximum height in pixels, or unbounded when omitted. */
	maxHeight?: number;
	/** Minimum width in pixels, or unbounded when omitted. */
	minWidth?: number;
	/** Minimum height in pixels, or unbounded when omitted. */
	minHeight?: number;
};

const outOfScope = (rendition: Rendition, kind: Rendition['kind'] | undefined) =>
	kind !== undefined && rendition.kind !== kind;

/**
 * Keep only video renditions inside a resolution bound (audio/subtitle renditions are kept). Provide a
 * ceiling, a floor, or both — a rendition is kept when it has no height (non-video) or fits every stated
 * side, so `capResolution({ minHeight: 480, maxHeight: 1080 })` serves a middle ladder.
 *
 * @group Manifest
 * @public
 */
export const capResolution = (limits: ResolutionCap): ManifestTransform => {
	const maxWidth = limits.maxWidth ?? Infinity;
	const maxHeight = limits.maxHeight ?? Infinity;
	const minWidth = limits.minWidth ?? 0;
	const minHeight = limits.minHeight ?? 0;
	return filterRenditions(r => r.height === null || (
		(r.width ?? 0) <= maxWidth && r.height <= maxHeight
		&& (r.width ?? Infinity) >= minWidth && r.height >= minHeight
	));
};

/**
 * Keep only renditions whose peak bitrate is within `[min, max]` bits/second (renditions with no
 * bitrate are kept). Omit a bound to leave it open.
 *
 * @group Manifest
 * @public
 */
export const filterBitrate = (range: RangeFilter): ManifestTransform => {
	const min = range.min ?? 0;
	const max = range.max ?? Infinity;
	return filterRenditions(r =>
		outOfScope(r, range.kind) || r.bandwidth === null || (r.bandwidth >= min && r.bandwidth <= max),
	);
};

/**
 * Keep only renditions whose frame rate is within `[min, max]` fps (renditions with no frame rate
 * are kept). Omit a bound to leave it open.
 *
 * @group Manifest
 * @public
 */
export const filterFramerate = (range: RangeFilter): ManifestTransform => {
	const min = range.min ?? 0;
	const max = range.max ?? Infinity;
	return filterRenditions(r =>
		outOfScope(r, range.kind) || r.frameRate === null || (r.frameRate >= min && r.frameRate <= max),
	);
};

/**
 * Keep only renditions whose audio channel count is within `[min, max]` (renditions with no channel
 * count — video, subtitles — are kept). Use it to drop surround audio for stereo-only targets, e.g.
 * `filterChannels({ max: 2 })`. Omit a bound to leave it open.
 *
 * @group Manifest
 * @public
 */
export const filterChannels = (range: RangeFilter): ManifestTransform => {
	const min = range.min ?? 0;
	const max = range.max ?? Infinity;
	return filterRenditions(r =>
		outOfScope(r, range.kind) || r.channels === null || (r.channels >= min && r.channels <= max),
	);
};

/**
 * Drop renditions whose video dynamic range is one of `ranges` — e.g. serve an SDR-only device an
 * HDR-free ladder with `dropByColorRange(['PQ', 'HLG'])`. Renditions with no signaled range (audio,
 * subtitles, unmarked SDR) are kept. The range comes from HLS `VIDEO-RANGE` or a DASH CICP
 * `TransferCharacteristics` property.
 *
 * @group Manifest
 * @public
 */
export const dropByColorRange = (ranges: VideoRange[]): ManifestTransform =>
	filterRenditions(r => r.videoRange === null || !ranges.includes(r.videoRange));

/**
 * Remove subtitle/text renditions. For DASH, drops AdaptationSets with `contentType="text"` or a
 * `<Role value="subtitle">`; for an HLS master, drops `#EXT-X-MEDIA:TYPE=SUBTITLES` renditions and
 * clears each variant's `SUBTITLES` group reference. Closed captions are left intact.
 *
 * @group Manifest
 * @public
 */
export const dropSubtitles = (): ManifestTransform => (manifest) => {
	if (manifest.format === 'dash') {
		const periods = mapShared(manifest.mpd.periods, (period) => {
			const adaptationSets = filterShared(
				period.adaptationSets,
				set => set.contentType !== 'text' && !set.roles.some(role => role.value === 'subtitle'),
			);
			return adaptationSets === period.adaptationSets ? period : { ...period, adaptationSets };
		});
		return periods === manifest.mpd.periods ? manifest : { format: 'dash', mpd: { ...manifest.mpd, periods } };
	}
	if (manifest.playlist.kind === 'master') {
		const master = manifest.playlist;
		const media = filterShared(master.media, rendition => rendition.type !== 'SUBTITLES');
		const groups = new Set(media.map(rendition => rendition.groupId));
		const variants = mapShared(master.variants, v => pruneSubtitlesGroup(v, groups));
		if (media === master.media && variants === master.variants) {
			return manifest;
		}
		return { format: 'hls', playlist: { ...master, media, variants } };
	}
	return manifest;
};

const isWatermarkingDescriptor = (descriptor: DashDescriptor): boolean =>
	variantFromSchemeIdUri(descriptor.schemeIdUri) !== null
	|| descriptor.schemeIdUri === WM_PACE_INFO_SCHEME_ID_URI;

/** What makes two ingest streams the same rendition, differing only in which variant they carry. */
const renditionIdentity = (variant: HlsVariant): string => JSON.stringify([
	variant.bandwidth, variant.averageBandwidth, variant.codecs, variant.resolution,
	variant.frameRate, variant.videoRange, variant.audioGroup, variant.videoGroup,
	variant.subtitlesGroup, variant.closedCaptionsGroup,
]);

/**
 * Tags the neutralizer knows but the AST may not model where it finds them. A master playlist keeps
 * unmodelled lines verbatim, so a watermarking tag written at that level survives as text unless it
 * is stripped here — and surviving means the sidecar's location reaches a device.
 */
const WATERMARKING_TAG_PREFIXES = [TAG_WMPACEINFO];

const withoutWatermarkingTags = (tags: string[]): string[] =>
	filterShared(tags, tag => !WATERMARKING_TAG_PREFIXES.some(prefix => tag.startsWith(prefix)));

/**
 * Turn an A/B watermarking *ingest* manifest into the *egress* one served to devices.
 *
 * Ingest manifests name both variants; the manifest a device receives must be neutral — the same
 * cacheable document for every viewer, naming neither variant, because the CDN edge is what picks
 * A or B per request. This strips the DASH `watermarking_variant` and `watermarking_wmpaceinfo`
 * `EssentialProperty` descriptors, the HLS `WATERMARKING-VARIANT` attributes and the
 * `#EXT-X-WMPACEINFO` tag, and collapses the per-variant duplicates down to one entry.
 *
 * Collapsing keeps the first of each group and therefore its URI, which an origin will usually
 * rewrite to the neutral path it serves; {@link rebaseManifest} is the pass for that. A manifest
 * carrying no watermarking signalling is returned unchanged, by reference.
 *
 * @group Watermarking
 * @public
 */
export const neutralizeWatermarking = (): ManifestTransform => (manifest) => {
	if (manifest.format === 'dash') {
		const periods = mapShared(manifest.mpd.periods, (period) => {
			const seen = new Set<string>();
			const kept = filterShared(period.adaptationSets, (set) => {
				if (!set.essentialProperties.some(isWatermarkingDescriptor)) {
					return true;
				}
				const identity = JSON.stringify([set.contentType, set.mimeType, set.lang, set.id]);
				if (seen.has(identity)) {
					return false;
				}
				seen.add(identity);
				return true;
			});
			const adaptationSets = mapShared(kept, (set) => {
				const essentialProperties = filterShared(
					set.essentialProperties, descriptor => !isWatermarkingDescriptor(descriptor));
				const representations = mapShared(set.representations, (representation) => {
					const properties = filterShared(
						representation.essentialProperties, descriptor => !isWatermarkingDescriptor(descriptor));
					return properties === representation.essentialProperties
						? representation
						: { ...representation, essentialProperties: properties };
				});
				if (essentialProperties === set.essentialProperties && representations === set.representations) {
					return set;
				}
				return { ...set, essentialProperties, representations };
			});
			return adaptationSets === period.adaptationSets ? period : { ...period, adaptationSets };
		});
		return periods === manifest.mpd.periods ? manifest : { format: 'dash', mpd: { ...manifest.mpd, periods } };
	}

	if (manifest.playlist.kind === 'media') {
		const media = manifest.playlist;
		const unknownTags = withoutWatermarkingTags(media.unknownTags);
		const segments = mapShared(media.segments, (segment) => {
			const tags = withoutWatermarkingTags(segment.unknownTags);
			return tags === segment.unknownTags ? segment : { ...segment, unknownTags: tags };
		});

		if (media.wmPaceInfoUri === null && unknownTags === media.unknownTags && segments === media.segments) {
			return manifest;
		}
		return { format: 'hls', playlist: { ...media, wmPaceInfoUri: null, unknownTags, segments } };
	}

	const master = manifest.playlist;
	const seenVariants = new Set<string>();
	const keptVariants = filterShared(master.variants, (variant) => {
		if (variant.watermarkingVariant === null) {
			return true;
		}
		const identity = renditionIdentity(variant);
		if (seenVariants.has(identity)) {
			return false;
		}
		seenVariants.add(identity);
		return true;
	});
	const variants = mapShared(keptVariants, variant =>
		variant.watermarkingVariant === null ? variant : { ...variant, watermarkingVariant: null });

	const seenRenditions = new Set<string>();
	const keptMedia = filterShared(master.media, (rendition) => {
		if (rendition.watermarkingVariant === null) {
			return true;
		}
		const identity = JSON.stringify([rendition.type, rendition.groupId, rendition.name, rendition.language]);
		if (seenRenditions.has(identity)) {
			return false;
		}
		seenRenditions.add(identity);
		return true;
	});
	const mediaRenditions = mapShared(keptMedia, rendition =>
		rendition.watermarkingVariant === null ? rendition : { ...rendition, watermarkingVariant: null });

	const unknownTags = withoutWatermarkingTags(master.unknownTags);

	if (
		variants === master.variants && mediaRenditions === master.media
		&& unknownTags === master.unknownTags
	) {
		return manifest;
	}
	return { format: 'hls', playlist: { ...master, variants, media: mediaRenditions, unknownTags } };
};

const rebaseLevel = (urls: MpdBaseURL[], parent: string): MpdBaseURL[] =>
	urls.length === 0 ? urls : urls.map(url => ({ ...url, value: resolveURL(url.value, parent) }));
const anchorOf = (resolved: MpdBaseURL[], parent: string): string => resolved[0]?.value ?? parent;

const rebaseMpd = (mpd: Mpd, base: string): Mpd => {
	let sawBaseUrl = mpd.baseURLs.length > 0;
	const mpdBaseURLs = rebaseLevel(mpd.baseURLs, base);
	const mpdAnchor = anchorOf(mpdBaseURLs, base);
	const periods = mpd.periods.map((period) => {
		sawBaseUrl = sawBaseUrl || period.baseURLs.length > 0;
		const periodBaseURLs = rebaseLevel(period.baseURLs, mpdAnchor);
		const periodAnchor = anchorOf(periodBaseURLs, mpdAnchor);
		const adaptationSets = period.adaptationSets.map((set) => {
			sawBaseUrl = sawBaseUrl || set.baseURLs.length > 0;
			const setBaseURLs = rebaseLevel(set.baseURLs, periodAnchor);
			const setAnchor = anchorOf(setBaseURLs, periodAnchor);
			const representations = mapShared(set.representations, (rep) => {
				sawBaseUrl = sawBaseUrl || rep.baseURLs.length > 0;
				const baseURLs = rebaseLevel(rep.baseURLs, setAnchor);
				return baseURLs === rep.baseURLs ? rep : { ...rep, baseURLs };
			});
			return { ...set, baseURLs: setBaseURLs, representations };
		});
		return { ...period, baseURLs: periodBaseURLs, adaptationSets };
	});

	return { ...mpd, baseURLs: sawBaseUrl ? mpdBaseURLs : [{ value: base, serviceLocation: null }], periods };
};

const rebaseHls = (manifest: Extract<Manifest, { format: 'hls' }>, base: string): Manifest => {
	const playlist = manifest.playlist;
	if (playlist.kind === 'master') {
		return {
			format: 'hls',
			playlist: {
				...playlist,
				variants: playlist.variants.map(v => ({ ...v, uri: resolveURL(v.uri, base) })),
				iFrameStreams: playlist.iFrameStreams.map(s => ({ ...s, uri: resolveURL(s.uri, base) })),
				media: mapShared(playlist.media, m =>
					m.uri === null ? m : { ...m, uri: resolveURL(m.uri, base) }),
			},
		};
	}
	return {
		format: 'hls',
		playlist: {
			...playlist,
			segments: playlist.segments.map(segment => ({
				...segment,
				uri: resolveURL(segment.uri, base),
				map: segment.map === null ? null : { ...segment.map, uri: resolveURL(segment.map.uri, base) },
				keys: mapShared(segment.keys, key =>
					key.uri === null ? key : { ...key, uri: resolveURL(key.uri, base) }),
			})),
		},
	};
};

/**
 * Resolve the manifest's relative URLs against `base` so it stays valid when served from a new
 * location. DASH `<BaseURL>` values are resolved level-by-level against their parent's resolved base
 * (preserving the mpd → period → set → rep chain and any absolute ancestor), and one is injected if
 * the manifest has none since segment templates resolve against it; HLS variant / rendition / segment
 * / init-map / key URIs are resolved directly. Absolute and opaque URIs (`https:`, `data:`, `skd:`)
 * are left unchanged, so the transform is idempotent.
 *
 * @group Manifest
 * @public
 */
export const rebaseManifest = (base: string): ManifestTransform => (manifest) => {
	if (manifest.format === 'dash') {
		return { format: 'dash', mpd: rebaseMpd(manifest.mpd, base) };
	}
	return rebaseHls(manifest, base);
};

/**
 * DRM signaling to inject with {@link drm}. Follows the CPIX tri-state model: a system absent from
 * `systems` gets no signaling; a listed system emits its scheme descriptor (and `<cenc:pssh>` /
 * `#EXT-X-KEY` when it carries a `pssh`). A listed system that cannot be signalled on the manifest
 * being transformed makes {@link drm} throw rather than silently emit less — except FairPlay on
 * DASH, which has no DASH descriptor and is dropped there by design.
 *
 * @group Manifest
 * @public
 */
export type DrmOptions = {
	/** Protection scheme for the DASH `mp4protection` descriptor. */
	scheme: ProtectionScheme;
	/** Default key id (16 bytes) → DASH `cenc:default_KID`. */
	defaultKid: Uint8Array;
	/** DRM systems to signal (by UUID, with their `pssh`). */
	systems: readonly DrmSystem[];
	/** HLS FairPlay key URI (e.g. `skd://<kid>`); required whenever `systems` lists FairPlay. */
	fairplayKeyUri?: string | null | undefined;
};

const dashContentProtections = (options: DrmOptions): ContentProtection[] =>
	dashContentProtectionSpecs({ scheme: options.scheme, defaultKid: options.defaultKid, systems: options.systems })
		.map((spec): ContentProtection => ({
			schemeIdUri: spec.schemeIdUri,
			refId: null,
			ref: null,
			value: spec.value,
			keyId: spec.defaultKid === null ? null : bytesToHexString(spec.defaultKid),
			psshBoxes: spec.pssh === null ? [] : [spec.pssh],
			foreignXml: [],
		}));

const hlsKeys = (options: DrmOptions): HlsKey[] =>
	hlsKeysOf({
		systems: options.systems,
		fairplayKeyUri: options.fairplayKeyUri,
		// The same scheme the DASH descriptor states. Dropping it here is what let one `drm()` call
		// describe the same content as `cenc` in the MPD and SAMPLE-AES - which is cbcs - in the
		// playlist.
		scheme: options.scheme,
	});

/**
 * Signal DRM on a single DASH `AdaptationSet`, which is what {@link drm} writes onto every set of
 * every Period. For a presentation whose sets are not all encrypted the same way, or one being
 * assembled set by set rather than transformed as a whole manifest.
 *
 * @group Manifest
 * @public
 */
export const drmAdaptationSet = (set: MpdAdaptationSet, options: DrmOptions): MpdAdaptationSet => ({
	...set,
	contentProtections: [...dashContentProtections(options), ...set.contentProtections],
});

/**
 * Signal DRM on the manifest. For a DASH MPD, prepends `<ContentProtection>` descriptors (the
 * `mp4protection` scheme + `cenc:default_KID`, then one per system with a `<cenc:pssh>`) to every
 * AdaptationSet. For an HLS **media** playlist, sets one `#EXT-X-KEY` per system on every segment
 * (Widevine `data:` pssh, PlayReady `data:` PRO, FairPlay `skd:`) — a player ignores KEYFORMATs it
 * doesn't know, so one playlist serves every OS. An HLS master carries no keys and is unchanged.
 *
 * This is the parse → transform → serialize DRM path (it re-serializes the manifest). To inject DRM
 * into a manifest **string** without reparsing or reformatting it, use {@link patchMpdContentProtection}
 * / {@link patchMediaPlaylistKeys}; to signal DRM while **generating** a manifest from scratch, use
 * {@link buildContentProtections}.
 *
 * @throws on an HLS media playlist, when a listed system cannot be signalled: FairPlay
 * without `fairplayKeyUri`, any other system without a `pssh`, or a PlayReady `pssh` that is not a
 * parseable `pssh` box.
 *
 * @group Manifest
 * @public
 */
export const drm = (options: DrmOptions): ManifestTransform => (manifest) => {
	if (manifest.format === 'dash') {
		const contentProtections = dashContentProtections(options);
		const periods = manifest.mpd.periods.map(period => ({
			...period,
			adaptationSets: period.adaptationSets.map(set => ({
				...set,
				contentProtections: [...contentProtections, ...set.contentProtections],
			})),
		}));
		return { format: 'dash', mpd: { ...manifest.mpd, periods } };
	}
	if (manifest.playlist.kind === 'media') {
		const keys = hlsKeys(options);
		if (keys.length === 0) {
			return manifest;
		}
		const segments = manifest.playlist.segments.map(segment => ({ ...segment, keys }));
		return { format: 'hls', playlist: { ...manifest.playlist, segments } };
	}
	return manifest;
};

/**
 * The role of a URL handed to a {@link mapSegmentUrls} mapper, so the mapping can depend on what the
 * URL points at.
 *
 * @group Manifest
 * @public
 */
export type SegmentUrlKind =
	/** A media segment (HLS segment line, DASH `SegmentTemplate@media` / `SegmentURL@media`). */
	| 'segment'
	/** An init segment (HLS `#EXT-X-MAP`, DASH `@initialization` / `Initialization@sourceURL`). */
	| 'init'
	/** An HLS `#EXT-X-STREAM-INF` variant playlist. */
	| 'variant'
	/** An HLS `#EXT-X-I-FRAME-STREAM-INF` playlist. */
	| 'iframe'
	/** An HLS `#EXT-X-MEDIA` rendition playlist (audio/subtitle group). */
	| 'rendition'
	/** A DASH `<BaseURL>`. */
	| 'baseUrl';

/**
 * URL rewriter for {@link mapSegmentUrls}: receives a URL, its {@link SegmentUrlKind}, and a per-kind
 * 0-based `index` (its position among URLs of that kind), and returns the replacement URL.
 *
 * @group Manifest
 * @public
 */
export type SegmentUrlMapper = (url: string, kind: SegmentUrlKind, index: number) => string;

const mapList = (
	urls: MpdBaseURL[],
	kind: SegmentUrlKind,
	map: (url: string, kind: SegmentUrlKind) => string,
): MpdBaseURL[] =>
	urls.length === 0 ? urls : urls.map(url => ({ ...url, value: map(url.value, kind) }));

const mapHlsUrls = (
	playlist: HlsMasterPlaylist | HlsMediaPlaylistAst,
	map: (url: string, kind: SegmentUrlKind) => string,
): HlsMasterPlaylist | HlsMediaPlaylistAst => {
	if (playlist.kind === 'master') {
		return {
			...playlist,
			variants: playlist.variants.map(v => ({ ...v, uri: map(v.uri, 'variant') })),
			iFrameStreams: playlist.iFrameStreams.map(s => ({ ...s, uri: map(s.uri, 'iframe') })),
			media: mapShared(playlist.media, m => (m.uri === null ? m : { ...m, uri: map(m.uri, 'rendition') })),
		};
	}
	const rewrittenMaps = new Map<HlsMap, HlsMap>();
	const segments = playlist.segments.map((segment) => {
		let nextMap = segment.map;
		if (segment.map !== null) {
			let rewritten = rewrittenMaps.get(segment.map);
			if (rewritten === undefined) {
				rewritten = { ...segment.map, uri: map(segment.map.uri, 'init') };
				rewrittenMaps.set(segment.map, rewritten);
			}
			nextMap = rewritten;
		}
		return { ...segment, uri: map(segment.uri, 'segment'), map: nextMap };
	});
	return { ...playlist, segments };
};

const mapDashUrls = (mpd: Mpd, map: (url: string, kind: SegmentUrlKind) => string): Mpd => {
	const mapInit = (init: SegmentBase['initialization']): SegmentBase['initialization'] =>
		init === null || init.sourceURL === null ? init : { ...init, sourceURL: map(init.sourceURL, 'init') };
	const mapTemplate = (template: SegmentTemplate | null): SegmentTemplate | null => template === null
		? null
		: {
				...template,
				media: template.media === null ? null : map(template.media, 'segment'),
				initialization: template.initialization === null ? null : map(template.initialization, 'init'),
			};
	const mapSegmentList = (list: SegmentList | null): SegmentList | null => list === null
		? null
		: {
				...list,
				initialization: mapInit(list.initialization),
				segments: list.segments.map(segment => ({ ...segment, media: map(segment.media, 'segment') })),
			};
	const mapSegmentBase = (base: SegmentBase | null): SegmentBase | null =>
		base === null ? base : { ...base, initialization: mapInit(base.initialization) };

	return {
		...mpd,
		baseURLs: mapList(mpd.baseURLs, 'baseUrl', map),
		periods: mpd.periods.map(period => ({
			...period,
			baseURLs: mapList(period.baseURLs, 'baseUrl', map),
			adaptationSets: period.adaptationSets.map(set => ({
				...set,
				baseURLs: mapList(set.baseURLs, 'baseUrl', map),
				segmentTemplate: mapTemplate(set.segmentTemplate),
				segmentList: mapSegmentList(set.segmentList),
				representations: set.representations.map(rep => ({
					...rep,
					baseURLs: mapList(rep.baseURLs, 'baseUrl', map),
					segmentTemplate: mapTemplate(rep.segmentTemplate),
					segmentList: mapSegmentList(rep.segmentList),
					segmentBase: mapSegmentBase(rep.segmentBase),
				})),
			})),
		})),
	};
};

/**
 * Rewrite every media-referencing URL in the manifest through `map`, which receives the URL, its
 * {@link SegmentUrlKind}, and a per-kind 0-based `index` (its position in playback/document order
 * among URLs of that kind — so segments number 0, 1, 2, …). Covers HLS variant / rendition / segment
 * / init-map URIs and DASH `<BaseURL>` / SegmentTemplate / SegmentList / SegmentBase URLs. Key URIs
 * are left to {@link drm} / {@link rebaseManifest}. The transform is pure; `map` may carry side
 * effects (e.g. recording a segment→origin table keyed by `index`) — that is the caller's concern.
 *
 * @group Manifest
 * @public
 */
export const mapSegmentUrls = (map: SegmentUrlMapper): ManifestTransform => (manifest) => {
	const counters = new Map<SegmentUrlKind, number>();
	const indexed = (url: string, kind: SegmentUrlKind): string => {
		const index = counters.get(kind) ?? 0;
		counters.set(kind, index + 1);
		return map(url, kind, index);
	};
	if (manifest.format === 'dash') {
		return { format: 'dash', mpd: mapDashUrls(manifest.mpd, indexed) };
	}
	return { format: 'hls', playlist: mapHlsUrls(manifest.playlist, indexed) };
};

/**
 * Builder for {@link toSegmentTemplate}: given a single-file DASH representation, returns its
 * replacement `SegmentTemplate`, or `null` to leave it untouched.
 *
 * @group Manifest
 * @public
 */
export type SegmentTemplateBuilder = (representation: MpdRepresentation) => SegmentTemplate | null;

/**
 * Repackage single-file (`SegmentBase`) DASH Representations as `SegmentTemplate` + `SegmentTimeline`.
 * The timeline comes from the media file's `sidx`, which requires I/O — so the caller reads it and
 * returns the replacement `SegmentTemplate` from `build`; this transform does the pure AST swap
 * (`segmentBase → null`, install the template, drop the single-file `<BaseURL>`). `build` returns
 * `null` to leave a Representation untouched. HLS and non-`SegmentBase` Representations are unchanged.
 *
 * @group Manifest
 * @public
 */
export const toSegmentTemplate = (build: SegmentTemplateBuilder): ManifestTransform => (manifest) => {
	if (manifest.format !== 'dash') {
		return manifest;
	}
	const periods = mapShared(manifest.mpd.periods, (period) => {
		const adaptationSets = mapShared(period.adaptationSets, (set) => {
			const representations = mapShared(set.representations, (rep) => {
				if (rep.segmentBase === null) {
					return rep;
				}
				const template = build(rep);
				return template === null
					? rep
					: { ...rep, segmentBase: null, segmentTemplate: template, baseURLs: [] };
			});
			return representations === set.representations ? set : { ...set, representations };
		});
		return adaptationSets === period.adaptationSets ? period : { ...period, adaptationSets };
	});
	return periods === manifest.mpd.periods ? manifest : { format: 'dash', mpd: { ...manifest.mpd, periods } };
};
