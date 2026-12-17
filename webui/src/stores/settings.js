import { defineStore } from 'pinia';
import { message, Modal } from 'ant-design-vue';

export const useSettingsStore = defineStore('settings', {
    state: () => ({
        token: localStorage.getItem('admin_token') || '',
        serverConfig: {},
        browserConfig: {},
        workerConfig: [],
        adapterConfig: {},
        adaptersMeta: []
    }),

    actions: {
        setToken(token) {
            this.token = token;
            if (token) {
                localStorage.setItem('admin_token', token);
            } else {
                localStorage.removeItem('admin_token');
            }
        },

        getHeaders() {
            const headers = { 'Content-Type': 'application/json' };
            if (this.token) {
                headers['Authorization'] = `Bearer ${this.token}`;
            }
            return headers;
        },

        async checkAuth() {
            try {
                const res = await fetch('/admin/status', {
                    headers: this.getHeaders()
                });
                return res.status !== 401;
            } catch (e) {
                return false;
            }
        },

        // Error-processing auxiliary functions
        async handleResponse(res, successMsg) {
            let data = {};
            try {
                data = await res.json();
            } catch (e) {
                // Ignore JSON Parsing error
            }

            if (res.ok) {
                if (successMsg) message.success(successMsg);
                return { success: true, data };
            } else {
                console.error('Request failed:', res.status, data);
                // Backend Return Format: { error: { message: "..." } } or { message: "..." }
                const errorMessage = data.error?.message || data.message || `Request failed: ${res.status} ${res.statusText}`;
                Modal.error({
                    title: 'Save Failed',
                    content: errorMessage,
                    okText: 'Okay.'
                });
                return { success: false, data };
            }
        },

        // --- Server Configuration ---
        async fetchServerConfig() {
            try {
                const res = await fetch('/admin/config/server', { headers: this.getHeaders() });
                if (res.ok) this.serverConfig = await res.json();
            } catch (e) {
                console.error('Fetch server config failed', e);
            }
        },
        async saveServerConfig(config) {
            try {
                const res = await fetch('/admin/config/server', {
                    method: 'POST',
                    headers: this.getHeaders(),
                    body: JSON.stringify(config)
                });
                const result = await this.handleResponse(res, 'Server settings saved successfully');
                if (result.success) {
                    this.serverConfig = config;
                    return true;
                }
            } catch (e) {
                Modal.error({ title: 'Save Failed (Network anomaly)', content: e.message });
            }
            return false;
        },

        // --- Browser Configuration ---
        async fetchBrowserConfig() {
            try {
                const res = await fetch('/admin/config/browser', { headers: this.getHeaders() });
                if (res.ok) this.browserConfig = await res.json();
            } catch (e) {
                console.error('Fetch browser config failed', e);
            }
        },
        async saveBrowserConfig(config) {
            try {
                const res = await fetch('/admin/config/browser', {
                    method: 'POST',
                    headers: this.getHeaders(),
                    body: JSON.stringify(config)
                });
                const result = await this.handleResponse(res, 'Browser Settings saved successfully');
                if (result.success) {
                    this.browserConfig = config;
                    return true;
                }
            } catch (e) {
                Modal.error({ title: 'Save Failed (Network anomaly)', content: e.message });
            }
            return false;
        },

        // --- Task instance configuration ---
        async fetchWorkerConfig() {
            try {
                // End changed to /admin/config/instances
                const res = await fetch('/admin/config/instances', { headers: this.getHeaders() });
                if (res.ok) this.workerConfig = await res.json();
            } catch (e) {
                console.error('Fetch instance configuration failed', e);
            }
        },
        async saveWorkerConfig(config) {
            try {
                // End changed to /admin/config/instances
                const res = await fetch('/admin/config/instances', {
                    method: 'POST',
                    headers: this.getHeaders(),
                    body: JSON.stringify(config)
                });
                const result = await this.handleResponse(res, 'Example configuration saved successfully');
                if (result.success) {
                    this.workerConfig = config;
                    return true;
                }
            } catch (e) {
                Modal.error({ title: 'Save Failed (Network anomaly)', content: e.message });
            }
            return false;
        },

        // --- Adapter Configuration & Metadata ---
        async fetchAdaptersMeta() {
            try {
                const res = await fetch('/admin/adapters', { headers: this.getHeaders() });
                if (res.ok) this.adaptersMeta = await res.json();
            } catch (e) {
                console.error('Fetch adapters meta failed', e);
            }
        },
        async fetchAdapterConfig() {
            try {
                const res = await fetch('/admin/config/adapters', { headers: this.getHeaders() });
                if (res.ok) this.adapterConfig = await res.json();
            } catch (e) {
                console.error('Fetch adapter config failed', e);
            }
        },
        async saveAdapterConfig(config) {
            try {
                const res = await fetch('/admin/config/adapters', {
                    method: 'POST',
                    headers: this.getHeaders(),
                    body: JSON.stringify(config)
                });
                const result = await this.handleResponse(res, 'Adaptor setup saved successfully');
                if (result.success) {
                    // Update local status by merging
                    this.adapterConfig = { ...this.adapterConfig, ...config };
                    return true;
                }
            } catch (e) {
                Modal.error({ title: 'Save Failed (Network anomaly)', content: e.message });
            }
            return false;
        }
    }
});
