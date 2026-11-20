/*!
 * Copyright (c) 2026-present, Vanilagy and contributors
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/// <reference types="dom-mediacapture-transform" preserve="true" />
/// <reference types="dom-webcodecs" preserve="true" />

import { Logging } from './logging';

const MEDIABUNNY_LOADED_SYMBOL = Symbol.for('mediabunny loaded');
if ((globalThis as Record<symbol, unknown>)[MEDIABUNNY_LOADED_SYMBOL]) {
	Logging._error(
		'[WARNING]\nMediabunny was loaded twice.'
		+ ' This will likely cause Mediabunny not to work correctly.'
		+ ' Check if multiple dependencies are importing different versions of Mediabunny,'
		+ ' or if something is being bundled incorrectly.',
	);
}
(globalThis as Record<symbol, unknown>)[MEDIABUNNY_LOADED_SYMBOL]
	= ((globalThis as Record<symbol, number>)[MEDIABUNNY_LOADED_SYMBOL] ?? 0) + 1;

export {
	MediabunnyError,
	MalformedInputError,
	UnsupportedMediaError,
	InvalidUsageError,
	RetryTimeoutError,
} from './errors';

export {
	Output,
	type OutputOptions,
	OutputTrack,
	OutputVideoTrack,
	OutputAudioTrack,
	OutputSubtitleTrack,
	OutputTrackGroup,
	type BaseTrackMetadata,
	type VideoTrackMetadata,
	type AudioTrackMetadata,
	type SubtitleTrackMetadata,
	type OutputEvents,
} from './output';
export {
	OutputFormat,
	AdtsOutputFormat,
	type AdtsOutputFormatOptions,
	AdaptiveOutputFormat,
	type AdaptiveOutputFormatOptions,
	CmafOutputFormat,
	type CmafOutputFormatOptions,
	FlacOutputFormat,
	type FlacOutputFormatOptions,
	DashOutputFormat,
	type DashOutputFormatOptions,
	HlsOutputFormat,
	type HlsOutputFormatOptions,
	type SegmentedOutputFormatOptions,
	type HlsOutputPlaylistInfo,
	type HlsOutputSegmentInfo,
	type SegmentPart,
	IsobmffOutputFormat,
	type IsobmffOutputFormatOptions,
	MkvOutputFormat,
	type MkvOutputFormatOptions,
	MovOutputFormat,
	Mp3OutputFormat,
	type Mp3OutputFormatOptions,
	Mp4OutputFormat,
	MpegTsOutputFormat,
	type MpegTsOutputFormatOptions,
	type MpegTsPrivateStreamDeclaration,
	OggOutputFormat,
	type OggOutputFormatOptions,
	AiffOutputFormat,
	type AiffOutputFormatOptions,
	Y4mOutputFormat,
	type Y4mOutputFormatOptions,
	WavOutputFormat,
	type WavOutputFormatOptions,
	WebMOutputFormat,
	type WebMOutputFormatOptions,
	type InclusiveIntegerRange,
	type TrackCountLimits,
} from './output-format';
export {
	MediaSource,
	VideoSource,
	AudioSource,
	SubtitleSource,
	AudioBufferSource,
	type AudioBufferSourceOptions,
	AudioSampleSource,
	CanvasSource,
	EncodedAudioPacketSource,
	EncodedVideoPacketSource,
	MediaStreamAudioTrackSource,
	type MediaStreamAudioTrackSourceOptions,
	MediaStreamVideoTrackSource,
	type MediaStreamVideoTrackSourceOptions,
	SubtitleCueSource,
	type SubtitleCueSourceOptions,
	TextSubtitleSource,
	VideoSampleSource,
} from './media-source';
export {
	type SubtitleConfig,
	type SubtitleCue,
	type SubtitlePlacement,
	type SubtitleTextRun,
	type TtmlProfile,
	type SubtitleMetadata,
	ttmlDocumentOf,
} from './subtitles';
export {
	type MediaCodec,
	type VideoCodec,
	type VideoBitDepth,
	extractVideoBitDepth,
	extractVideoProfileAndLevel,
	type AudioCodec,
	type SubtitleCodec,
	DNXHD_FOURCC,
	VIDEO_BIT_DEPTHS,
	VIDEO_CODECS,
	AUDIO_CODECS,
	PCM_AUDIO_CODECS,
	NON_PCM_AUDIO_CODECS,
	SUBTITLE_CODECS,
} from './codec';
export {
	canDecode,
	canDecodeVideo,
	canDecodeAudio,
	getDecodableCodecs,
	getDecodableVideoCodecs,
	getDecodableAudioCodecs,
} from './decode';
export {
	type VideoEncodingConfig,
	type VideoEncodingAdditionalOptions,
	type VideoTransformOptions,
	type VideoEncoderControls,
	type VideoSampleFlusher,
	type VideoSampleProcessor,
	type AudioEncodingConfig,
	type AudioEncodingAdditionalOptions,
	type AudioTransformOptions,
	canEncode,
	canEncodeVideo,
	canEncodeAudio,
	canEncodeSubtitles,
	getEncodableCodecs,
	getEncodableVideoCodecs,
	getEncodableAudioCodecs,
	getEncodableSubtitleCodecs,
	getFirstEncodableVideoCodec,
	getFirstEncodableAudioCodec,
	getFirstEncodableSubtitleCodec,
	Quality,
	type QualityCapOptions,
	type QualityOptions,
	type QualitativeQualityOptions,
	type QuantitativeQualityOptions,
	type QualityLevel,
	// eslint-disable-next-line @typescript-eslint/no-deprecated
	QUALITY_VERY_LOW,
	// eslint-disable-next-line @typescript-eslint/no-deprecated
	QUALITY_LOW,
	// eslint-disable-next-line @typescript-eslint/no-deprecated
	QUALITY_MEDIUM,
	// eslint-disable-next-line @typescript-eslint/no-deprecated
	QUALITY_HIGH,
	// eslint-disable-next-line @typescript-eslint/no-deprecated
	QUALITY_VERY_HIGH,
} from './encode';
export {
	Target,
	type TargetEvents,
	type TargetRequest,
	AppendOnlyStreamTarget,
	BufferTarget,
	type BufferTargetOptions,
	FilePathTarget,
	type FilePathTargetOptions,
	NullTarget,
	PathedTarget,
	RangedTarget,
	StreamTarget,
	type StreamTargetOptions,
	type StreamTargetChunk,
} from './target';
export {
	type AnyIterable,
	ConcurrentRunner,
	type DeepReadonly,
	EventEmitter,
	type EventListenerOptions,
	type FilePath,
	type MaybePromise,
	type WideVideoColorSpaceInit,
} from './misc';
export {
	Logging,
	LogLevel,
	type LoggingEvents,
} from './logging';
export {
	type ByteRange,
	getSidxDurationSeconds,
	getSidxIndexRange,
	setSidxReferencedSizes,
	getSidxInitRange,
	getSidxMaxSegmentDuration,
	getSegmentCompositionOffset,
	getSegmentPresentationTime,
	getSegmentDecodeTime,
	getSidxPeakBitrate,
	isInitializationSegment,
	getSidxSegmentOffsets,
	getInitSegmentTimescales,
	getInitSegmentTracks,
	type IsobmffTrackInfo,
	type IsobmffChunkInfo,
	type IsobmffKeyFrameRange,
	chunksOf,
	getSegmentTrackIds,
	readSegmentHead,
	type IsobmffSegmentHead,
	removeIsobmffBoxes,
	renumberFragments,
	segmentsOf,
	type IsobmffFileLayout,
	type IsobmffSegmentInfo,
	iterateIsobmffBoxes,
	type IsobmffBoxInfo,
	setSegmentDecodeTime,
	parsePsshBoxContents,
	psshBoxesAreEqual,
	rebaseSegmentDecodeTime,
	type PsshBox,
	type PsshBoxContents,
	type SidxBox,
	type SidxReference,
	type TrackEncryptionInfo,
} from './isobmff/isobmff-misc';
export {
	type Rational,
	type Rectangle,
	type Rotation,
	type SetOptional,
	type SetRequired,
	type TransformationMatrix,
} from './misc';
export {
	type TrackType,
	ALL_TRACK_TYPES,
} from './output';
export {
	Source,
	type SourceEvents,
	SourceRef,
	type SourceRequest,
	BlobSource,
	type BlobSourceOptions,
	BufferSource,
	CustomPathedSource,
	CustomSource,
	type CustomSourceOptions,
	FilePathSource,
	type FilePathSourceOptions,
	PathedSource,
	// eslint-disable-next-line @typescript-eslint/no-deprecated
	StreamSource,
	// eslint-disable-next-line @typescript-eslint/no-deprecated
	type StreamSourceOptions,
	RangedSource,
	ReadableStreamSource,
	type ReadableStreamSourceOptions,
	UrlSource,
	type UrlSourceOptions,
} from './source';
export {
	InputFormat,
	type InputFormatOptions,
	AdtsInputFormat,
	DashInputFormat,
	ImfInputFormat,
	FlacInputFormat,
	IsobmffInputFormat,
	type IsobmffInputFormatOptions,
	HlsInputFormat,
	type DashInputFormatOptions,
	type HlsInputFormatOptions,
	MatroskaInputFormat,
	Mp3InputFormat,
	Mp4InputFormat,
	MpegTsInputFormat,
	MxfInputFormat,
	OggInputFormat,
	QuickTimeInputFormat,
	AiffInputFormat,
	AIFF,
	Y4mInputFormat,
	Y4M,
	WaveInputFormat,
	WebMInputFormat,
	ALL_FORMATS,
	DASH_FORMATS,
	HLS_FORMATS,
	ADTS,
	DASH,
	IMF,
	FLAC,
	HLS,
	MATROSKA,
	MP3,
	MP4,
	MPEG_TS,
	MXF,
	OGG,
	QTFF,
	WAVE,
	WEBM,
} from './input-format';
export {
	Input,
	type InputOptions,
	type InbandEvent,
	type InputEvents,
	InputDisposedError,
	UnsupportedInputFormatError,
} from './input';
export {
	type DurationMetadataRequestOptions,
} from './demuxer';
export {
	InputTrack,
	InputVideoTrack,
	InputAudioTrack,
	InputSubtitleTrack,
	type InputTrackQuery,
	type FrameRateMetrics,
	type FrameRateMetricsOptions,
	type PacketStats,
	type StartTimecode,
	asc,
	desc,
	prefer,
} from './input-track';
export {
	formatTimecode,
	parseTimecode,
} from './timecode';
export {
	type Afd,
	AFD_CODES,
	parsePacketAfd,
} from './afd';
export {
	type AncillaryFrame,
	type AncillaryPacket,
	ancillaryCaptionsOf,
	ancillaryPacketsOf,
} from './ancillary';
export {
	EncodedPacket,
	type EncodedPacketSideData,
	type PacketType,
} from './packet';
export {
	AudioSample,
	type AudioSampleInit,
	type AudioSampleCopyToOptions,
	AudioSampleResource,
	VideoSample,
	type VideoSampleInit,
	type VideoSamplePixelFormat,
	VideoSampleColorSpace,
	VideoSampleResource,
	type VideoSampleTransformOptions,
	type VideoSampleTransformationDescription,
	type CropRectangle,
	VIDEO_SAMPLE_PIXEL_FORMATS,
	type VideoDataPlane,
	registerVideoSampleTransformer,
} from './sample';
export {
	AudioBufferSink,
	AudioSampleSink,
	BaseMediaSampleSink,
	CanvasSink,
	type CanvasSinkOptions,
	EncodedPacketSink,
	type PacketRetrievalOptions,
	SubtitleCueSink,
	VideoSampleSink,
	type VideoSinkDecoderOptions,
	type WrappedAudioBuffer,
	type WrappedCanvas,
} from './media-sink';
export {
	Conversion,
	type ConversionOptions,
	type ConversionVideoOptions,
	type ConversionAudioOptions,
	type ConversionSubtitleOptions,
	type ConversionCopyOptions,
	type ConversionExecuteOptions,
	ConversionCanceledError,
	type DiscardedTrack,
} from './conversion';
export {
	CustomVideoDecoder,
	CustomVideoEncoder,
	CustomAudioDecoder,
	CustomAudioEncoder,
	registerDecoder,
	registerEncoder,
} from './custom-coder';
export {
	type MetadataTags,
	type AttachedImage,
	RichImageData,
	AttachedFile,
	type TrackDisposition,
} from './metadata';

export {
	HLS_MIME_TYPE,
	TAG_STREAM_INF,
	TAG_I_FRAME_STREAM_INF,
	TAG_MEDIA,
	TAG_EXTINF,
	TAG_MAP,
	TAG_KEY,
	TAG_MEDIA_SEQUENCE,
	TAG_BYTERANGE,
	TAG_PROGRAM_DATE_TIME,
	TAG_DISCONTINUITY,
	TAG_DISCONTINUITY_SEQUENCE,
	TAG_PART,
	TAG_PART_INF,
	TAG_SERVER_CONTROL,
	TAG_PRELOAD_HINT,
	TAG_TARGETDURATION,
	TAG_ENDLIST,
	TAG_PLAYLIST_TYPE,
	TAG_IMAGE_STREAM_INF,
	TAG_IMAGES_ONLY,
	TAG_TILES,
	TAG_I_FRAMES_ONLY,
	AttributeList,
	HlsPlaylistVariables,
	TAG_DEFINE,
	TAG_SESSION_KEY,
	TAG_SESSION_DATA,
	TAG_START,
	TAG_CONTENT_STEERING,
	TAG_DATERANGE,
	TAG_BITRATE,
	TAG_GAP,
	TAG_SKIP,
	TAG_RENDITION_REPORT,
	canIgnoreLine,
} from './hls/hls-misc';

export {
	encodeVideoLadder,
	type LadderRung,
	type VideoLadderOptions,
} from './ladder';

export { hlsVersionOf } from './hls/hls-version';

export {
	parseHlsPlaylist,
	type HlsPlaylist,
	type HlsMasterPlaylist,
	type HlsMediaPlaylistAst,
	type HlsParseNote,
	type HlsVariant,
	type HlsImageStream,
	type HlsTiles,
	type HlsIFrameStream,
	type HlsMediaRendition,
	type HlsSegment,
	type HlsMap,
	type HlsKey,
	type HlsSessionData,
	type HlsStart,
	type HlsClientAttribute,
	type HlsContentSteering,
	type HlsDateRange,
	type HlsSkip,
	type HlsRenditionReport,
	type HlsPart,
	type HlsPreloadHint,
	type HlsServerControl,
} from './hls/hls-playlist-parser';

export {
	hlsMasterPlaylist,
	hlsMediaPlaylist,
	hlsMediaRendition,
	hlsPart,
	hlsContentSteering,
	hlsDateRange,
	hlsImageStream,
	hlsTiles,
	hlsIFrameStream,
	hlsKey,
	hlsMap,
	hlsPreloadHint,
	hlsRenditionReport,
	hlsSegment,
	hlsSessionData,
	hlsSkip,
	hlsStart,
	hlsVariant,
} from './hls/hls-playlist-builder';
export { HlsImageStreamSource } from './hls/hls-image-stream';
export type { HlsImageSheetInfo, HlsImageStreamSourceOptions, HlsTileLayout } from './hls/hls-image-stream';
export {
	type HlsReloadDirective,
	type HlsReloadState,
	hlsReloadDirective,
	hlsReloadState,
	hlsRetainsParts,
} from './hls/hls-reload';

export { serializeHls } from './hls/hls-serializer';

export {
	concatHlsMediaPlaylists,
	rewriteHlsMasterUrisToBasename,
	type HlsMediaPlaylistConcatInput,
	type HlsMediaPlaylistConcatResult,
} from './hls/hls-concat';

export {
	Tag,
} from './hls/hls-tag';
export {
	type HlsEntry,
	type HlsEntryType,
	SegmentInfoEntry,
	EncryptionInfoEntry,
	DiscontinuityEntry,
	PlacementOpportunityEntry,
	ProgramDateTimeEntry,
} from './hls/hls-entries';
export {
	type HlsPlaylistType,
	type HlsMediaPlaylistStreamType,
	type HlsEncryptionMethod,
	type HlsContainerType,
	type HlsVideoInfo,
	type HlsAudioInfo,
	type HlsAudioCodecSpecificData,
	type HlsTextInfo,
	type HlsMediaInfo,
	type HlsParams,
	type HlsCeaCaption,
	adjustHlsVideoCodec,
} from './hls/hls-types';
export {
	BandwidthEstimator,
} from './bandwidth-estimator';
export {
	MediaPlaylist,
} from './hls/hls-media-playlist';
export {
	MasterPlaylist,
} from './hls/hls-master-playlist';

export {
	DASH_MIME_TYPE,
	parseISODuration,
	parseISODateTime,
	parseByteRange,
	parseFrameRate,
	resolveURL,
	resolveBaseURL,
	getSegmentName,
	substituteTemplate,
	type SegmentTemplateValues,
	normaliseKeyId,
	psshContentsOffset,
	type DashRational,
} from './dash/dash-misc';
export {
	parseMpd,
	type ParseMpdOptions,
	MpdParseError,
	type Mpd,
	type MpdBaseURL,
	type MpdContentSteering,
	type MpdPeriod,
	type MpdAdaptationSet,
	type MpdServiceDescription,
	type MpdRepresentation,
	type SegmentTemplate,
	type SegmentTimelineEntry,
	type SegmentList,
	type SegmentBase,
	type ByteRange as DashByteRange,
	type ContentProtection,
	type DashDescriptor,
	type DashUrlElement,
	type MpdContentPopularityRate,
	type MpdEvent,
	type MpdEventStream,
	type MpdInitializationReference,
	type MpdLabel,
	type MpdPopularityRate,
	type MpdProducerReferenceTime,
	type MpdRandomAccess,
	type MpdRepresentationBaseChildren,
	type MpdResync,
	type MpdSwitching,
	emptyRepresentationBaseChildren,
} from './dash/dash-mpd-parser';

export {
	mpd,
	mpdAdaptationSet,
	mpdPeriod,
	mpdRepresentation,
	mpdSegmentBase,
	mpdSegmentList,
	mpdSegmentTemplate,
	mpdSegmentUrl,
	type MpdSegmentUrl,
	mpdBaseURL,
	mpdContentSteering,
	mpdThumbnailTile,
	readMpdThumbnailTile,
	type MpdThumbnailTile,
	THUMBNAIL_TILE_SCHEME_ID_URI,
	THUMBNAIL_TILE_SCHEME_ID_URI_LEGACY,
	mpdServiceDescription,
} from './dash/dash-mpd-factories';

export {
	concatMpdPeriods,
	type MpdConcatInput,
	type MpdConcatResult,
} from './dash/dash-concat';

export {
	type Element,
	type ContentProtectionElement,
} from './dash/dash-content-protection';
export {
	XmlNode,
} from './dash/dash-xml-node';
export { serializeMpd } from './dash/dash-mpd-serializer';
export {
	type Manifest,
	type ManifestTransform,
	parseManifest,
	serializeManifest,
	pipeManifest,
} from './manifest';

export {
	type WmPaceInfo,
	encodeWmPaceInfo,
	decodeWmPaceInfo,
	wmPaceInfoBox,
	readWmPaceInfo,
	WM_PACE_INFO_SEI_UUID,
	wmPaceInfoSeiNalUnit,
	readWmPaceInfoSei,
	wmPaceInfoTsDescriptor,
	readWmPaceInfoTsDescriptor,
	zeroPadWmPaceInfo,
	readSegmentWmPaceInfo,
	readAllWmPaceInfo,
	type SegmentWmPaceInfo,
} from './watermarking/wm-pace-info';
export {
	type WmByteRangeSidecar,
	type WmDiscreteSidecar,
	type WmSidecar,
	type WmVariantSubPath,
	WM_PACE_INFO_SCHEME_ID_URI,
	variantSchemeIdUri,
	variantFromSchemeIdUri,
	serializeWmSidecar,
} from './watermarking/wm-signalling';
export {
	type WmVariantIvState,
	variantIv,
	encryptVariantSegment,
	variantEncryptor,
	type VariantEncryptor,
} from './watermarking/wm-encryption';
export {
	type VariantAlignment,
	variantsAligned,
	layoutsAligned,
	sourcesAligned,
} from './watermarking/wm-alignment';
export {
	type VariantLayout,
	type LayoutRange,
	variantLayoutOf,
} from './watermarking/wm-layout';
export {
	type Rendition,
	type RenditionPredicate,
	type VideoRange,
	type RangeFilter,
	type ResolutionCap,
	filterRenditions,
	dropCodecs,
	keepCodecs,
	capResolution,
	filterBitrate,
	filterFramerate,
	filterChannels,
	dropByColorRange,
	dropSubtitles,
	neutralizeWatermarking,
	rebaseManifest,
	type DrmOptions,
	drm,
	drmAdaptationSet,
	type SegmentUrlKind,
	type SegmentUrlMapper,
	mapSegmentUrls,
	type SegmentTemplateBuilder,
	toSegmentTemplate,
} from './manifest-transforms';
export {
	AdaptationSetXmlNode,
	RepresentationBaseXmlNode,
	RepresentationXmlNode,
} from './dash/dash-representation-xml-node';
export {
	AdaptationSet,
	type AdaptationSetRole,
	type RepresentationCounter,
} from './dash/dash-adaptation-set';
export {
	Period,
} from './dash/dash-period';
export {
	type Clock as DashClock,
	MpdBuilder,
} from './dash/dash-mpd-builder';
export {
	addContentProtectionElements,
} from './dash/dash-mpd-utils';
export {
	Representation,
	type RepresentationStateChangeListener,
	SuppressFlag,
} from './dash/dash-representation';
export {
	type DashProfile,
	type MpdType,
	type UtcTiming,
	type CeaCaption,
	type MpdParams,
	type MpdOptions,
	type SegmentInfo,
	createDefaultMpdOptions,
} from './dash/dash-types';
export {
	type ContainerType as DashContainerType,
	type TextType as DashTextType,
	type AudioCodecSpecificData as DashAudioCodecSpecificData,
	type VideoInfo as DashVideoInfo,
	type AudioInfo as DashAudioInfo,
	type TextInfo as DashTextInfo,
	type ContentProtectionEntry as DashContentProtectionEntry,
	type ProtectedContent as DashProtectedContent,
	type MediaInfo as DashMediaInfo,
} from './dash/dash-media-info';
export {
	languageToShortestForm,
	languageToISO6392,
} from './misc';
export {
} from './dash/dash-fourcc';
export {
	ENCRYPTED_MP4_SCHEME,
	PSSH_ELEMENT_NAME,
	MSPRO_ELEMENT_NAME,
	TRANSFER_FUNCTION_PQ,
	TRANSFER_FUNCTION_HLG,
	getLanguage,
	getCodecs,
	getSupplementalCodecs,
	getSupplementalProfiles,
	getBaseCodec,
	getAdaptationSetKey,
	floatToXmlString,
	secondsToXmlDuration,
	getDurationAttribute,
	hexToUUID,
} from './dash/dash-mpd-utils';
export {
	type CmafKeyPeriod,
	type CmafTrackKey,
	type EncryptCmafOptions,
	encryptCmaf,
	checkSliceHeaders,
	encryptCmafInit,
	cmafEncryptedLayout,
	encryptCmafSegment,
} from './crypto/cmaf-encryptor';
export {
	type EncryptWebmOptions,
	type WebmTrackKey,
	encryptWebm,
	encryptWebmInit,
	encryptWebmSegment,
} from './crypto/webm-encryptor';
export {
	type HlsAes128Options,
	encryptHlsAes128,
	buildHlsAes128KeyTag,
} from './crypto/hls-aes128';
export {
	type SampleAesOptions,
	sampleAesEncryptAdtsFrame,
	sampleAesEncryptAnnexBAccessUnit,
	sampleAesEncryptAudioFrame,
	sampleAesEncryptVideoNal,
} from './crypto/sample-aes';
export {
	type ProtectionScheme,
} from './crypto/subsample-generator';
export {
	type DrmSystem,
	CBCS_HLS_METHOD,
	buildContentProtections,
	buildCbcsContentProtections,
	serializeContentProtection,
	patchMpdContentProtection,
	buildCbcsHlsKey,
	buildHlsKeys,
	CENC_HLS_METHOD,
	hlsKeysOf,
	hlsMethodForScheme,
	patchMediaPlaylistKeys,
} from './manifest-protection';
export {
	WIDEVINE_SYSTEM_ID,
	FAIRPLAY_SYSTEM_ID,
	MARLIN_SYSTEM_ID,
	COMMON_SYSTEM_ID,
	PLAYREADY_SYSTEM_ID,
	buildWidevinePssh,
	buildCommonPssh,
	buildPlayReadyObject,
	buildPlayReadyPssh,
} from './crypto/pssh';
export {
	type EmsgOptions,
	buildEmsgBox,
	readEmsgs,
	parseEmsgBody,
	type Emsg,
	insertBoxesBeforeMoof,
} from './emsg';
export { TargetWriter } from './target-writer';
export {
	type SmoothFragmentTiming,
	type TfrfOptions,
	buildTfxdBox,
	addSmoothFragmentTiming,
	type SmoothFragmentTimingOptions,
	buildTfrfBox,
	insertBoxesIntoTraf,
} from './smooth-streaming';
export {
	readScte35Sections,
	parseSpliceInfoSection,
	SCTE35_BINARY_SCHEME,
	type Scte35Section,
	type ScannedScte35Section,
} from './mpeg-ts/scte35';
export {
	readMpegTsPrivateStreams,
	readPrivatePesPayloads,
	type DvbSubtitleStream,
	type MpegTsPrivateStream,
	type PrivatePesPayload,
	type TeletextPage,
} from './mpeg-ts/private-streams';
export { addScte35Section } from './mpeg-ts/scte35-output';
export type { Scte35SectionOptions } from './mpeg-ts/scte35-output';
export { addPrivatePesPayload } from './mpeg-ts/private-streams-output';
export { addId3Metadata, ID3_EMSG_SCHEME } from './mpeg-ts/id3-output';
export {
	editUnitsToSeconds,
	imfMarkersOnTimeline,
	parseAssetMap,
	parseCompositionPlaylist,
	parsePackingList,
	resolveImfPackage,
	verifyImfPackage,
} from './imf/imf-package';
export type {
	ImfAssetCheck,
	ImfAssetMapEntry,
	ImfComposition,
	ImfMarker,
	ImfPackageCheck,
	ImfPackingListEntry,
	ImfPlacedMarker,
	ImfResolvedPackage,
	ImfResource,
	ImfSequenceKind,
	ImfUuid,
	ImfVirtualTrack,
} from './imf/imf-package';
export {
	buildLhvcConfigRecord,
	buildVexuBox,
	extractLayerIdForHevc,
	extractTemporalIdForHevc,
	inspectHevcLayers,
	lhvcConfigFromBitstream,
	parseHevcVpsExtension,
	parseHvccConfigRecord,
	parseLhvcConfigRecord,
	parseVexuBox,
	vexuInfoFromVpsExtension,
} from './mvhevc';
export type {
	HevcLayerInfo,
	HevcVpsLayerInfo,
	LhvcConfig,
	VexuEye,
	VexuInfo,
	VexuPacking,
	VexuProjection,
} from './mvhevc';
export { StatMux } from './statmux';
export type { StatMuxOptions, StatMuxProgram } from './statmux';
export { MptsMultiplexer } from './mpeg-ts/mpts-multiplexer';
export type { MptsMultiplexerOptions, MptsProgram, MptsProgramResult } from './mpeg-ts/mpts-multiplexer';
export {
	type SegmentBoundary,
	segmentIndexOf,
	muxSegment,
} from './segment-index';
export {
	type DoviConfig,
	doviConfigBoxName,
	doviSampleEntryFourCc,
	doviSupplementalFourCc,
	parseDoviConfigRecord,
	serializeDoviConfigRecord,
	doviCodecString,
	doviCompatibleBrand,
} from './dovi';
export {
	buildDolbyVisionProfile81Rpu,
	type DolbyVisionLevel1,
	type DolbyVisionLevel5,
	type DolbyVisionLevel6,
	type DolbyVisionRpuOptions,
} from './dovi-rpu';
export {
	type MasteringDisplayMetadata,
	type ContentLightLevel,
	type HdrStaticMetadata,
	type MultiviewConfiguration,
	type VideoDecoderConfigWithHdr,
	parseMasteringDisplayMetadata,
	parseContentLightLevel,
	parseSeiHdrMetadata,
	buildMdcvBox,
	buildClliBox,
} from './hdr-metadata';
export { type SeiCodec } from './sei';
export {
	FrameFillError,
	UnsupportedFillCodecError,
	MissingParameterSetsError,
	UnsupportedTilesError,
	MissingKeyFrameError,
	MalformedSampleError,
	UnsupportedReferenceMarkingError,
	ReferencePictureNotHeldError,
} from './frame-fill-errors';
export {
	type SkipFrameOptions,
	type KeyFrameFillOptions,
	buildSkipFrames,
	buildKeyFrameFill,
} from './skip-frames';
export {
	type ReferencePicture,
	type ReferencePictureSet,
	referencePicturesAfter,
} from './reference-pictures';
export {
	type ClosedCaptionChannel,
	type ClosedCaptionBytePair,
	type ClosedCaptionCodec,
	type ClosedCaptionsMetadata,
	parsePacketClosedCaptions,
} from './closed-captions';
export {
	type VideoSliceType,
	type Av1FilmGrainState,
	type Av1FilmGrainStateReader,
	type VideoQuantizer,
	type VideoQuantizerCodec,
	type VideoQuantizerReader,
	type VideoQuantizerScale,
	readVideoSliceType,
	createAv1FilmGrainStateReader,
	createVideoQuantizerReader,
} from './bitstream-info';

// 🐡🦔
