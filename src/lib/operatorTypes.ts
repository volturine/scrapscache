/** Shapes of the admin API that the server and the operator dashboard share. */

export type AccountSummary = {
	accountId: string;
	envelopeCount: number;
	ciphertextBytes: number;
	storageBytes: number;
	lastSeenAt: number;
	maxBytes: number;
	maxBytesOverridden: boolean;
	syncPerMinute: number;
	syncPerMinuteOverridden: boolean;
};

export type RuntimeSettings = {
	maxAccountBytes: number;
	syncPerMinute: number;
	maxConcurrentSyncRequests: number;
	retentionInactiveDays: number;
	allowIndexing: boolean;
	vapidSubject: string;
};

export type RuntimeSettingsState = {
	values: RuntimeSettings;
	defaults: RuntimeSettings;
	overrides: Partial<RuntimeSettings>;
};

export type RuntimeSettingsPatch = Partial<{
	[Key in keyof RuntimeSettings]: RuntimeSettings[Key] | null;
}>;
