<script setup>
import { ref, onMounted } from 'vue';
import { useSystemStore } from '@/stores/system';
import {
    DesktopOutlined,
    PieChartOutlined,
    ChromeOutlined,
    FieldTimeOutlined,
    LineChartOutlined,
    SyncOutlined,
    CheckCircleOutlined,
    CloseCircleOutlined
} from '@ant-design/icons-vue';

const systemStore = useSystemStore();
const refreshing = ref(false);
const refreshData = async () => {
    if (refreshing.value) return;
    refreshing.value = true;
    try {
        await Promise.all([systemStore.fetchStatus(), systemStore.fetchStats()]);
    } finally {
        refreshing.value = false;
    }
};

const formatUptime = (seconds) => {
    const d = Math.floor(seconds / (3600 * 24));
    const h = Math.floor((seconds % (3600 * 24)) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (d > 0) return `${d}Jesus. ${h}Hours ${m}min`;
    if (h > 0) return `${h}Hours ${m}min`;
    return `${m}min`;
};

const formatMemory = (mb) => {
    if (!mb || mb === 0) return '0 MB';
    if (mb > 1024) {
        return parseFloat((mb / 1024).toFixed(2)) + ' GB';
    }
    return parseFloat(Number(mb).toFixed(2)) + ' MB';
};

const getLoadColor = (usage) => {
    if (usage < 50) return '#52c41a'; // Green
    if (usage < 80) return '#faad14'; // Orange
    return '#f5222d'; // Red
};

// StateMap
const getStatusConfig = (status) => {
    const map = {
        'normal': { color: 'green', text: 'Normal Mode (Normal)' },
        'headless': { color: 'blue', text: 'Headless Mode (Headless)' },
        'xvfb': { color: 'purple', text: 'Virtual Display (Xvfb)' }
    };
    return map[status] || { color: 'red', text: 'Not Run' };
};

onMounted(refreshData);
</script>

<template>
    <a-layout style="width: 100%; background: transparent;">
        <div style="display: flex; justify-content: flex-end; margin-bottom: 16px;">
            <a-button @click="refreshData" :loading="refreshing">
                <template #icon><SyncOutlined /></template>
                Refresh Status
            </a-button>
        </div>
        <!-- Security mode warning banners -->
        <a-alert v-if="systemStore.safeMode?.enabled" type="error" show-icon style="margin-bottom: 16px;" closable>
            <template #message>
                <span style="font-weight: 600;">⚠️ Security mode</span>
            </template>
            <template #description>
                <div>
                    <p style="margin-bottom: 8px;">
                        The browser control is not available because the service failed to enter secure mode due to initialization.
                    </p>
                    <p style="margin-bottom: 8px; color: #cf1322;">
                        <b>Reason:</b>{{ systemStore.safeMode.reason }}
                    </p>
                    <p style="margin: 0;">
                        Please go.「System Settings」Restart service after changing the correct configuration.
                    </p>
                </div>
            </template>
        </a-alert>

        <!-- Responsive layout: cell phone vertically, computer horizontally -->
        <a-row :gutter="[16, 16]" style="margin-bottom: 24px">
            <!-- System Info Card -->
            <a-col :xs="24" :md="12">
                <a-card title="system status" :bordered="false" style="height: 100%">
                    <a-space direction="vertical" style="width: 100%" size="middle">
                        <div style="display: flex; justify-content: space-between;">
                            <span>
                                <DesktopOutlined /> System Version:
                            </span>
                            <b>{{ systemStore.systemVersion }}</b>
                        </div>
                        <div style="display: flex; justify-content: space-between;">
                            <span>
                                <FieldTimeOutlined /> Run Time:
                            </span>
                            <b>{{ formatUptime(systemStore.uptime) }}</b>
                        </div>
                        <div style="display: flex; justify-content: space-between;">
                            <span>
                                <ChromeOutlined /> status:
                            </span>
                            <a-tag :color="getStatusConfig(systemStore.status).color">
                                {{ getStatusConfig(systemStore.status).text }}
                            </a-tag>
                        </div>

                        <div>
                            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                                <span>
                                    <LineChartOutlined /> CPU Usage rate:
                                </span>
                                <span>{{ systemStore.cpuUsage }}%</span>
                            </div>
                            <a-progress :percent="systemStore.cpuUsage"
                                :stroke-color="getLoadColor(systemStore.cpuUsage)" :show-info="false" />
                        </div>

                        <div>
                            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                                <span>
                                    <PieChartOutlined /> Memory Usage:
                                </span>
                                <span>{{ formatMemory(systemStore.memoryUsage.used) }} / {{
                                    formatMemory(systemStore.memoryUsage.total) }}</span>
                            </div>
                            <a-progress
                                :percent="Math.round((systemStore.memoryUsage.used / systemStore.memoryUsage.total) * 100) || 0"
                                :stroke-color="getLoadColor((systemStore.memoryUsage.used / systemStore.memoryUsage.total) * 100)"
                                :show-info="false" />
                        </div>
                    </a-space>
                </a-card>
            </a-col>

            <!-- Statistical card -->
            <a-col :xs="24" :md="12">
                <a-card title="Browser and History Statistics" :bordered="false" style="height: 100%">
                    <a-row :gutter="16" style="margin-bottom: 24px">
                        <a-col :span="12">
                            <a-statistic title="Number of windows" :value="systemStore.stats.workers || 0">
                                <template #suffix>
                                    <span style="font-size: 14px; color: #8c8c8c;">individual</span>
                                </template>
                            </a-statistic>
                        </a-col>
                        <a-col :span="12">
                            <a-statistic title="Number of instances" :value="systemStore.stats.instances || 0">
                                <template #suffix>
                                    <span style=" font-size: 14px; color: #8c8c8c;">individual</span>
                                </template>
                            </a-statistic>
                        </a-col>
                    </a-row>
                    <a-row :gutter="16" style="margin-top: 16px">
                        <a-col :span="12">
                            <a-statistic title="Today's a success." :value="systemStore.stats.success || 0">
                                <template #prefix>
                                    <CheckCircleOutlined style="color: #52c41a" />
                                </template>
                            </a-statistic>
                        </a-col>
                        <a-col :span="12">
                            <a-statistic title="Today's failure" :value="systemStore.stats.failed || 0">
                                <template #prefix>
                                    <CloseCircleOutlined style="color: #ff4d4f" />
                                </template>
                            </a-statistic>
                        </a-col>
                    </a-row>
                </a-card>
            </a-col>
        </a-row>

    </a-layout>
</template>