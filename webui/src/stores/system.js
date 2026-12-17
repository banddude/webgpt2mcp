import { defineStore } from 'pinia';
import { message } from 'ant-design-vue';
import { useSettingsStore } from './settings';

export const useSystemStore = defineStore('system', {
    state: () => ({
        // system status
        status: '',
        version: '1.0.0',
        systemVersion: '',
        uptime: 0,
        cpuUsage: 0,
        memoryUsage: {
            total: 0,
            used: 0,
            free: 0
        },

        // Security Mode Status
        safeMode: {
            enabled: false,
            reason: null
        },

        // dashboard statistical information
        stats: {
            totalRequests: 0,
            successRate: 0,
            activeWorkers: 0,
            totalWorkers: 0,
            avgResponseTime: 0,
            success: 0,
            failed: 0
        }
    }),

    actions: {
        // Get System Status
        async fetchStatus() {
            const settingsStore = useSettingsStore();
            try {
                const response = await fetch('/admin/status', {
                    headers: settingsStore.getHeaders()
                });
                // If Back 401, Status update will fail, by App.vue Authentication check processing
                if (response.ok) {
                    const data = await response.json();
                    this.$patch(data);
                }
            } catch (error) {
                console.error('Failed to fetch system status:', error);
            }
        },

        // Fetch dashboard statistics
        async fetchStats() {
            const settingsStore = useSettingsStore();
            try {
                const response = await fetch('/admin/stats', {
                    headers: settingsStore.getHeaders()
                });
                if (response.ok) {
                    const data = await response.json();
                    this.stats = data;
                }
            } catch (error) {
                console.error('Failed to fetch stats:', error);
            }
        },

        // restart service
        async restartService(options = {}) {
            const settingsStore = useSettingsStore();
            const { loginMode, workerName } = options;
            try {
                const response = await fetch('/admin/restart', {
                    method: 'POST',
                    headers: {
                        ...settingsStore.getHeaders(),
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ loginMode, workerName })
                });
                const data = await response.json();
                if (data.success) {
                    message.success(data.message || 'Service restarting...');
                    return true;
                } else {
                    message.error('Restart Failed');
                    return false;
                }
            } catch (error) {
                message.error('Failed to restart request');
                return false;
            }
        },

        // stop service
        async stopService() {
            const settingsStore = useSettingsStore();
            try {
                const response = await fetch('/admin/stop', {
                    method: 'POST',
                    headers: settingsStore.getHeaders()
                });
                const data = await response.json();
                if (data.success) {
                    message.success(data.message || 'Service stopped...');
                    return true;
                } else {
                    message.error('Stop Failure');
                    return false;
                }
            } catch (error) {
                message.error('Stop Request Failed');
                return false;
            }
        }
    }
});
