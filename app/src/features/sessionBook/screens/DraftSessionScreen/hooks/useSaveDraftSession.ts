import { getRecordingOptionsToSave } from "features/sessionBook/utils/sessionFile";
import { useCallback } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { getAppMode } from "store/selectors";
import { getUserAuthDetails } from "store/slices/global/user/selectors";
import { CONSTANTS as GLOBAL_CONSTANTS } from "@requestly/requestly-core";
import {
  getSessionRecordingAttributes,
  getSessionRecordingEvents,
  getSessionRecordingMetaData,
  getTrimmedSessionData,
} from "store/features/session-recording/selectors";
import { sessionRecordingActions } from "store/features/session-recording/slice";
import { saveRecording } from "backend/sessionRecording/saveRecording";
import { compressEvents, getSessionEventsToSave } from "features/sessionBook/utils/sessionEvents";
import { trackDraftSessionSaved, trackDraftSessionSaveFailed } from "features/sessionBook/analytics";
import { toast } from "utils/Toast";
import { DebugInfo, SessionSaveMode } from "features/sessionBook/types";
import PATHS from "config/constants/sub/paths";
import { getActiveWorkspaceId } from "store/slices/workspaces/selectors";

export const useSaveDraftSession = () => {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const appMode = useSelector(getAppMode);
  const user = useSelector(getUserAuthDetails);
  const activeWorkspaceId = useSelector(getActiveWorkspaceId);
  const sessionRecordingMetadata = useSelector(getSessionRecordingMetaData);
  const sessionAttributes = useSelector(getSessionRecordingAttributes);
  const sessionEvents = useSelector(getSessionRecordingEvents);
  const trimmedSessionData = useSelector(getTrimmedSessionData);

  const saveDraftSessionHandler = useCallback(
    async (recordingOptions: DebugInfo[], source: string) => {
      const sessionEventsToSave = trimmedSessionData?.events ?? sessionEvents;
      const attributes = {
        ...sessionAttributes,
        duration: trimmedSessionData?.duration ?? sessionAttributes?.duration,
      };
      const sessionMetadata = { ...sessionRecordingMetadata, sessionAttributes: attributes };

      const recordingOptionsToSave = getRecordingOptionsToSave(recordingOptions);

      return saveRecording(
        user?.details?.profile?.uid,
        activeWorkspaceId ?? null,
        sessionMetadata,
        compressEvents(getSessionEventsToSave(sessionEventsToSave, recordingOptionsToSave)),
        recordingOptionsToSave,
        source,
        null
      ).then((response) => {
        if (response?.success) {
          toast.success("Recording saved successfully");
          trackDraftSessionSaved({
            session_length: sessionRecordingMetadata?.sessionAttributes?.duration,
            options: recordingOptionsToSave,
            type: SessionSaveMode.ONLINE,
            source,
            recording_mode: sessionRecordingMetadata?.recordingMode,
          });

          let path = "/" + PATHS.SESSIONS.RELATIVE + "/saved/" + response?.firestoreId;
          if (appMode === GLOBAL_CONSTANTS.APP_MODES.DESKTOP)
            path = PATHS.SESSIONS.DESKTOP.SAVED_WEB_SESSION_VIEWER.ABSOLUTE + `/${response?.firestoreId}`;
          navigate(path, {
            state: { fromApp: true, viewAfterSave: true },
          });
        } else {
          toast.error(response?.message);
          trackDraftSessionSaveFailed(response?.message);
        }
        dispatch(sessionRecordingActions.setTrimmedSessiondata(null));
      });
    },
    [
      appMode,
      activeWorkspaceId,
      dispatch,
      navigate,
      user,
      sessionEvents,
      sessionRecordingMetadata,
      trimmedSessionData,
      sessionAttributes,
    ]
  );

  return {
    saveDraftSession: saveDraftSessionHandler,
  };
};
