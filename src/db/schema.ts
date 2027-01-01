import type { ITask } from "@/api/types/Task";
import type { IProject } from "@/api/types/Project";
import type { IProjectGroup } from "@/api/types/ProjectGroup";
import type { ITag } from "@/api/types/Tag";

export interface DeviceInfo {
	deviceId: string;
	deviceLabel: string;
}

export type SyncMeta = {
	lastFullSync: number;
	lastDeltaSync: number;

	deviceId: string;
	deviceLabel?: string;
	devices: DeviceInfo[];

	schemaVersion: number;
};

export type LocalTask = {
	localId: string;             // ALWAYS present (UUID)
	taskId: string;              // TickTick ID (optional until synced)
	task: ITask;

	updatedAt: number;
	lastVaultSync?: number;
	lastModifiedByDeviceId?: string;

	deleted?: boolean;
	// Brainforest fork: the `updatedAt` of the deletion whose vault line the
	// user chose to keep. A later deletion has another `updatedAt`, so it asks.
	deletionKept?: number;
	file: string;

	source: "ticktick" | "obsidian";
};

export type LocalProject = {
	id: string;
	project: IProject;

	// Lifecycle state of the list, derived from TickTick and from the user's
	// choice when they were asked what to do with it.
	archived?: boolean;   // TickTick reports the list as archived (closed)
	deleted?: boolean;    // the list no longer exists in TickTick
	syncPaused?: boolean; // the plugin must not sync this list
	// The user paused this list from the plugin (not a lifecycle decision made
	// for an archived/deleted list). Paused lists stay paused until resumed.
	userPaused?: boolean;
	// Original file location before the list file was moved into the
	// "archived lists" folder, so it can be put back when unarchived.
	archivedFromPath?: string;
	// The user chose "skip" when an archived file could not be restored
	// because a file already existed at the target location. While the file
	// stays in the archive folder the plugin must not ask again.
	restoreSkipped?: boolean;
};

export type LocalProjectGroup = {
	id: string;
	group: IProjectGroup;
};

export type LocalFile = {
	path: string;
	defaultProjectId?: string;
	managedByPlugin?: boolean; // true = plugin manages location, false/undefined = user manages
	// Brainforest fork: the default list came from the note's own
	// `tickticksync-project` property (which vault sync carries), not only
	// from this device's database.
	defaultFromProperty?: boolean;
	// Brainforest fork: the note became a list's note from its property while
	// it held task lines not yet in TickTick. Those wait for the user (a
	// Notice with a button) instead of being sent by the automatic sync.
	heldNewTasks?: boolean;
	// Brainforest fork: the note became a list's note on this device only
	// through its property (the record didn't have it as that list's note).
	// It is not the plugin's own list note, whatever its name, so it is never
	// renamed or moved without the user's button.
	adoptedFromProperty?: boolean;
};

export type LocalTag = {
	name: string;
	tag: ITag;
};

export type JournalEntry = {
	id?: number;
	timestamp: number;
	deviceId: string;
	action: string;
	details?: unknown;
};

export type TaskFileMapping = {
	id: string;            // `${localId}:${file}`
	localId: string;
	taskId?: string;
	file: string;
	section?: string;
	createdAt: number;
};


export type DBData = {
	tasks: LocalTask[];
	projects: LocalProject[];
	projectGroups: LocalProjectGroup[];
	files: LocalFile[];
	meta: SyncMeta;
};

export const defaultDBData: DBData = {
	tasks: [],
	projects: [],
	projectGroups: [],
	files: [],
	meta: {
		lastFullSync: 0,
		lastDeltaSync: 0,
		deviceId: "",
		deviceLabel: undefined,
		devices: [],
		schemaVersion: 2,
	}
};
