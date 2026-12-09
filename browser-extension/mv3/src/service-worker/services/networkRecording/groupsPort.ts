import { CAPABILITY_RESPONSE_DETAILS, RESPONSE_DETAILS_VERSION } from "common/networkRecordingProtocol";
import type {
  GroupsManifest,
  NetworkRecordingPortMessage,
  PortAnalyticsMessage,
  RecorderAnalyticsEvent,
} from "common/networkRecordingProtocol";
import type { RecordingGroups } from "./recordingGroups";

// Message order on the `network-recording` port. Kept free of chrome.* so the order LTS depends on
// (state before the port is registered, manifest strictly before complete) can be asserted in tests.

export const toPortAnalytics = (event: RecorderAnalyticsEvent): PortAnalyticsMessage => ({
  type: "analytics",
  ...event,
});

/** Messages sent on a subscribe, in order. The caller posts them synchronously, then registers the port. */
export const buildSubscribeMessages = (input: {
  targetTabId: number;
  entries: unknown[];
  active: boolean;
  groups?: RecordingGroups;
  retainedManifest?: GroupsManifest;
}): NetworkRecordingPortMessage[] => {
  const { targetTabId, entries, active, groups, retainedManifest } = input;
  const messages: NetworkRecordingPortMessage[] = [{ type: "subscribed", targetTabId }];
  entries.forEach((entry) => messages.push({ type: "entry", entry }));

  if (groups) {
    messages.push(groups.buildState(targetTabId));
    groups.analyticsBacklog().forEach((event) => messages.push(toPortAnalytics(event)));
  }
  if (!active) messages.push(...buildCompleteMessages(retainedManifest));
  return messages;
};

/** Manifest first, then complete: the FE closes the port on complete, so nothing may follow it. */
export const buildCompleteMessages = (manifest?: GroupsManifest): NetworkRecordingPortMessage[] =>
  manifest ? [{ type: "manifest", manifest }, { type: "complete" }] : [{ type: "complete" }];

/** Only a literal `true` opts in, and only where the side panel API exists (Chrome and Edge). */
export const acceptsGroupsOptIn = (config: { groups?: unknown }, sidePanelAvailable: boolean): boolean =>
  config.groups === true && sidePanelAvailable;

/**
 * The details version a recording runs at, or 0 when it does not. A literal `true` asks for 1 and a
 * positive integer asks for that version; anything else is absent. Needs `extraHeaders` (Chrome, Edge).
 */
export const acceptsResponseDetailsOptIn = (
  config: { responseDetails?: unknown },
  extraHeadersAvailable: boolean
): number => {
  if (!extraHeadersAvailable) return 0;
  const requested = config.responseDetails;
  if (requested === true) return 1;
  if (typeof requested === "number" && Number.isInteger(requested) && requested >= 1) {
    return Math.min(requested, RESPONSE_DETAILS_VERSION);
  }
  return 0;
};

/** An external sender's origin: Chrome's `sender.origin`, else the origin of `sender.url`. */
export const senderOrigin = (sender: { origin?: string; url?: string } | undefined): string | undefined => {
  if (sender?.origin) return sender.origin;
  if (!sender?.url) return undefined;
  try {
    return new URL(sender.url).origin;
  } catch {
    return undefined;
  }
};

/**
 * A response-details recording streams cookies and auth headers, so only the origin that started it
 * may subscribe. `boundOrigin` is undefined for every other recording, which keeps today's behaviour;
 * a details recording whose start had no origin is bound to "" and answers nobody.
 */
export const refusesSubscriber = (boundOrigin: string | undefined, portOrigin: string | undefined): boolean =>
  boundOrigin !== undefined && (!portOrigin || portOrigin !== boundOrigin);

/** The metadata `capabilities` key, advertised exactly where the START opt-in is accepted. */
export const buildMetadataCapabilities = (extraHeadersAvailable: boolean) =>
  extraHeadersAvailable ? { capabilities: { [CAPABILITY_RESPONSE_DETAILS]: RESPONSE_DETAILS_VERSION } } : {};

/** The `getExtensionMetadata` reply; the same shape whether or not the state reads succeeded. */
export const buildMetadataReply = (
  base: { name: string; version: string; isExtensionEnabled: boolean; incognitoAllowed: boolean },
  extraHeadersAvailable: boolean
) => ({ ...base, ...buildMetadataCapabilities(extraHeadersAvailable) });

/** The START payload sent to the page's body recorder; `responseDetails` only for a details recording. */
export const buildBodyCaptureStartPayload = (maxPayloadSize: number | undefined, responseDetailsVersion?: number) => ({
  maxPayloadSize,
  ignoreMediaResponse: true,
  ...(responseDetailsVersion >= 1 ? { responseDetails: responseDetailsVersion } : {}),
});

/**
 * The START reply. `groups: true` and `responseDetails: <v>` appear only when that opt-in was
 * accepted; otherwise it is byte-identical to today's.
 */
export const buildStartReply = <M extends string>(input: {
  targetTabId: number;
  openedMode: M;
  groupsEnabled: boolean;
  responseDetailsVersion?: number;
}) => ({
  success: true as const,
  targetTabId: input.targetTabId,
  openedMode: input.openedMode,
  ...(input.groupsEnabled ? { groups: true as const } : {}),
  ...(input.responseDetailsVersion >= 1 ? { responseDetails: input.responseDetailsVersion } : {}),
});
