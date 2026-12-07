import { LogService } from "./log-service";
import { NotificationService } from "./notification-service";
import { ViewStateService } from "./view-state-service";
import { ReaderDocumentCache } from "./reader-document-cache";

import type { App } from "obsidian";
import type { ZoteroReaderSettings } from "settings/types";
import type ZoteroReader from "main";

/**
 * Minimal service locator for the reader plugin — a stripped-down version of
 * ZotFlow's container keeping only what the reader views need
 * (settings, logging, notifications, view-state persistence, document cache).
 */
class ServiceLocator {
    private _app: App;
    private _plugin: ZoteroReader;
    private _settings: ZoteroReaderSettings;
    private _initialized = false;

    private _logService: LogService;
    private _notificationService: NotificationService;
    private _viewStateService: ViewStateService;
    private _readerDocumentCache: ReaderDocumentCache;

    initialize(plugin: ZoteroReader, settings: ZoteroReaderSettings) {
        this._plugin = plugin;
        this._app = plugin.app;
        this._settings = settings;

        this._logService = new LogService();
        this._notificationService = new NotificationService();
        this._viewStateService = new ViewStateService(
            this._plugin,
            this._logService,
            () => this._settings,
        );
        this._readerDocumentCache = new ReaderDocumentCache();

        this._initialized = true;
        this._logService.info("Services initialized.", "ServiceLocator");
    }

    private assertInitialized(): void {
        if (!this._initialized) {
            throw new Error(
                "ServiceLocator not initialized. Call initialize() first.",
            );
        }
    }

    updateSettings(newSettings: ZoteroReaderSettings) {
        this.assertInitialized();
        this._settings = newSettings;
    }

    get app() {
        this.assertInitialized();
        return this._app;
    }

    get settings() {
        this.assertInitialized();
        return this._settings;
    }

    get logService() {
        this.assertInitialized();
        return this._logService;
    }

    get notificationService() {
        this.assertInitialized();
        return this._notificationService;
    }

    get viewStateService() {
        this.assertInitialized();
        return this._viewStateService;
    }

    get readerDocumentCache() {
        this.assertInitialized();
        return this._readerDocumentCache;
    }
}

/** Singleton `ServiceLocator` instance providing access to main-thread services. */
export const services = new ServiceLocator();
