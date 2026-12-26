// Device persistence. IndexedDB is the durable source of truth; localStorage is handled
// separately as a blob-free fast-boot mirror by noteStorage.ts.
// Every workspace has its own database, `scrapscache-profile-<id>`, and none is special.
// One small device database, `scrapscache-device`, lists them for the service worker
// and caches link previews.

// The pieces are in this folder by what they hold; this file is what the rest of
// the app imports.

export { DEVICE_DB_NAME, resolveDbName } from './names.js';

export {
	DeleteBlockedError,
	closeDeviceDatabase,
	deleteProfileDatabase,
	dropDatabase,
	forgetReleasedProfiles,
	getDB,
	getDeviceDB,
	isProfileReleased,
	onProfileDeleted,
	onWorkspaceOutdated,
	releaseProfile,
	resumeProfile,
	setRegisteredWorkspaces,
	waitForDeviceWrites
} from './connection.js';

export {
	clearSyncOutbox,
	commitSyncControl,
	getOutboxGeneration,
	getSyncOutboxKeys,
	markSyncOutbox,
	uploadGeneration
} from './outbox.js';

export {
	attachmentWritesLock,
	bulkPutNotes,
	deleteNote,
	getAllNotesMetadata,
	getStoredAttachmentVersions,
	holdAttachmentWrites,
	hydrateNoteAttachments,
	mergeNote,
	notesAwaitingAttachments,
	pruneOrphanImageBlobs,
	putNote,
	readStoredAttachmentVersions,
	saveNote,
	UNFINISHED_PREFIX
} from './notes.js';

export {
	addFiredReminderKeys,
	claimFiredReminderKey,
	deleteLabelRecordingIt,
	deleteSyncState,
	estimateProfileBytes,
	getAllLabels,
	getFiredReminderKeys,
	getSyncState,
	getSyncStateEntries,
	mergeStoredLabels,
	mergeWorkspaceState,
	rewriteWorkspace,
	saveLabel,
	setSyncState,
	type HeldBytes,
	type RewritePlan,
	type StoredWorkspace
} from './workspace.js';
