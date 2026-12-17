<script setup>
import { ref, onMounted, computed } from 'vue';
import { useSettingsStore } from '@/stores/settings';
import {
    ReloadOutlined,
    DeleteOutlined,
    DownloadOutlined,
    WarningOutlined,
    CloseCircleOutlined,
    InfoCircleOutlined,
    BugOutlined,
    CheckCircleOutlined
} from '@ant-design/icons-vue';
import { message, Modal } from 'ant-design-vue';

const settingsStore = useSettingsStore();

const logs = ref([]);
const loading = ref(false);
const total = ref(0);
const searchText = ref('');
const levelFilter = ref('all');

// Statistical Query Related
const dateRange = ref([]);
const rangeStats = ref({ success: 0, failed: 0, days: 0 });
const statsLoading = ref(false);

// Log Level Configuration
const levelConfig = {
    'INFO': { color: '#1890ff', icon: InfoCircleOutlined },
    'WARN': { color: '#faad14', icon: WarningOutlined },
    'ERRO': { color: '#ff4d4f', icon: CloseCircleOutlined },
    'DBUG': { color: '#722ed1', icon: BugOutlined }
};

// Get Log
const fetchLogs = async () => {
    if (loading.value) return;
    loading.value = true;
    try {
        const res = await fetch('/admin/logs?lines=500', {
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            const data = await res.json();
            logs.value = parseLogs(data.logs || []);
            total.value = data.total || 0;
        }
    } catch (e) {
        message.error('Failed to get log');
    } finally {
        loading.value = false;
    }
};

// Parsing log lines
const parseLogs = (lines) => {
    return lines.map((line, index) => {
        // format: 2025-12-20 17:00:00.000 [INFO] [Module] Message
        const match = line.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) \[(\w+)\] \[([^\]]+)\] (.*)$/);
        if (match) {
            return {
                id: index,
                time: match[1],
                level: match[2],
                module: match[3],
                message: match[4],
                raw: line
            };
        }
        return { id: index, raw: line, level: 'INFO', time: '', module: '', message: line };
    });
};

// Filtered Log (update on top))
const filteredLogs = computed(() => {
    const filtered = logs.value.filter(log => {
        // Level Filter
        if (levelFilter.value !== 'all' && log.level !== levelFilter.value) {
            return false;
        }
        // Search Filter
        if (searchText.value) {
            const search = searchText.value.toLowerCase();
            return log.raw.toLowerCase().includes(search);
        }
        return true;
    });
    // Invert the array, the latest log is displayed at the top
    return filtered.reverse();
});

// Clear Log
const clearLogs = () => {
    Modal.confirm({
        title: 'Confirm Clear Log',
        content: 'This action will remove all system log files and continue?',
        okText: 'Confirm clearance.',
        okType: 'danger',
        cancelText: 'Cancel',
        async onOk() {
            try {
                const res = await fetch('/admin/logs', {
                    method: 'DELETE',
                    headers: settingsStore.getHeaders()
                });
                if (res.ok) {
                    message.success('Logs cleared');
                    logs.value = [];
                    total.value = 0;
                } else {
                    message.error('Clearing failed');
                }
            } catch (e) {
                message.error('Request Failed');
            }
        }
    });
};

// Export Log
const exportLogs = () => {
    const content = logs.value.map(l => l.raw).join('\n');
    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `system-${new Date().toISOString().split('T')[0]}.log`;
    a.click();
    URL.revokeObjectURL(url);
};

// Query Date Range Statistics
const fetchRangeStats = async () => {
    if (!dateRange.value || dateRange.value.length !== 2) {
        rangeStats.value = { success: 0, failed: 0, days: 0 };
        return;
    }

    statsLoading.value = true;
    try {
        const [start, end] = dateRange.value;
        const res = await fetch(
            `/admin/stats/range?start=${start.format('YYYY-MM-DD')}&end=${end.format('YYYY-MM-DD')}`,
            { headers: settingsStore.getHeaders() }
        );
        if (res.ok) {
            rangeStats.value = await res.json();
        }
    } catch (e) {
        message.error('Failed to get statistics');
    } finally {
        statsLoading.value = false;
    }
};

// Delete the selected range of statistics
const clearRangeStats = () => {
    if (!dateRange.value || dateRange.value.length !== 2) {
        message.warning('Select the date range first');
        return;
    }

    Modal.confirm({
        title: 'Confirm Delete',
        content: `Confirm to Delete ${dateRange.value[0].format('YYYY-MM-DD')} to ${dateRange.value[1].format('YYYY-MM-DD')} The statistics??`,
        okText: 'delete',
        okType: 'danger',
        cancelText: 'Cancel',
        async onOk() {
            try {
                const [start, end] = dateRange.value;
                const res = await fetch(
                    `/admin/stats/range?start=${start.format('YYYY-MM-DD')}&end=${end.format('YYYY-MM-DD')}`,
                    { method: 'DELETE', headers: settingsStore.getHeaders() }
                );
                if (res.ok) {
                    message.success('Statistics deleted');
                    rangeStats.value = { success: 0, failed: 0, days: 0 };
                }
            } catch (e) {
                message.error('Failed to delete');
            }
        }
    });
};

onMounted(() => {
    fetchLogs();
});

</script>

<template>
    <!-- Statistical Query Panel -->
    <a-card title="Request for Statistics" :bordered="false">
        <template #extra>
            <a-button type="link" danger size="small" @click="clearRangeStats"
                :disabled="!dateRange || dateRange.length !== 2">
                <template #icon>
                    <DeleteOutlined />
                </template>
                Delete Statistics
            </a-button>
        </template>

        <div class="stats-content">
            <a-range-picker v-model:value="dateRange" :format="'YYYY-MM-DD'" :placeholder="['Start date', 'End date']"
                size="small" class="stats-date-picker" @change="fetchRangeStats" />

            <a-divider type="vertical" style="height: 32px; margin: 0 16px" />

            <a-spin :spinning="statsLoading" size="small">
                <div class="stats-numbers">
                    <div class="stat-item success">
                        <CheckCircleOutlined />
                        <span class="stat-value">{{ rangeStats.success }}</span>
                        <span class="stat-label">succeeded</span>
                    </div>
                    <div class="stat-item error">
                        <CloseCircleOutlined />
                        <span class="stat-value">{{ rangeStats.failed }}</span>
                        <span class="stat-label">failed</span>
                    </div>
                    <div class="stat-item neutral">
                        <span class="stat-value">{{ rangeStats.days }}</span>
                        <span class="stat-label">Jesus.</span>
                    </div>
                </div>
            </a-spin>
        </div>
    </a-card>

    <!-- System Log -->
    <a-card title="System Log" :bordered="false" style="margin-top: 24px">
        <!-- Toolbar -->
        <div class="toolbar">
            <!-- First row: Level filtering and operation button -->
            <div class="toolbar-row">
                <a-select v-model:value="levelFilter" style="width: 90px" size="small">
                    <a-select-option value="all">all</a-select-option>
                    <a-select-option value="INFO">INFO</a-select-option>
                    <a-select-option value="WARN">WARN</a-select-option>
                    <a-select-option value="ERRO">ERROR</a-select-option>
                    <a-select-option value="DBUG">DEBUG</a-select-option>
                </a-select>
                <a-space :size="4">
                    <a-tooltip title="Refresh Log">
                        <a-button size="small" :loading="loading" @click="fetchLogs">
                            <template #icon>
                                <ReloadOutlined />
                            </template>
                        </a-button>
                    </a-tooltip>
                    <a-tooltip title="Export Log">
                        <a-button size="small" @click="exportLogs">
                            <template #icon>
                                <DownloadOutlined />
                            </template>
                        </a-button>
                    </a-tooltip>
                    <a-tooltip title="Clear Log">
                        <a-button size="small" danger @click="clearLogs">
                            <template #icon>
                                <DeleteOutlined />
                            </template>
                        </a-button>
                    </a-tooltip>
                </a-space>
            </div>
            <!-- Second line: Search box -->
            <div class="toolbar-row">
                <a-input-search v-model:value="searchText" placeholder="Search Log" size="small" enter-button allow-clear
                    style="width: 100%;" />
            </div>
        </div>

        <!-- Statistical information -->
        <div style="margin-bottom: 12px; color: #8c8c8c; font-size: 12px;">
            Total {{ total }} entry log, currently displayed {{ filteredLogs.length }} Article
        </div>

        <!-- Log List -->
        <div class="log-container">
            <div v-for="log in filteredLogs" :key="log.id" class="log-line" :class="'level-' + log.level.toLowerCase()">
                <div class="log-meta">
                    <a-tag :color="levelConfig[log.level]?.color || '#8c8c8c'" size="small" style="margin: 0;">
                        {{ log.level }}
                    </a-tag>
                    <span class="log-module">[{{ log.module }}]</span>
                    <span class="log-time">{{ log.time }}</span>
                </div>
                <span class="log-message">{{ log.message }}</span>
            </div>
            <a-empty v-if="filteredLogs.length === 0" description="No logs yet" />
        </div>
    </a-card>
</template>

<style scoped>
.log-container {
    max-height: 600px;
    overflow-y: auto;
    overflow-x: auto;
    font-family: 'Consolas', 'Monaco', monospace;
    font-size: 12px;
    background: #fafafa;
    border-radius: 4px;
    padding: 12px;
}

.log-line {
    padding: 4px 0;
    border-bottom: 1px solid #f0f0f0;
    display: flex;
    align-items: baseline;
    gap: 4px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.log-line:hover {
    background: #e6f7ff;
    white-space: normal;
    word-break: break-all;
}

.log-meta {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}

.log-time {
    color: #8c8c8c;
}

.log-module {
    color: #1890ff;
    margin-right: 4px;
}

.log-message {
    color: #333;
    overflow: hidden;
    text-overflow: ellipsis;
}

.level-erro .log-message {
    color: #ff4d4f;
}

.level-warn .log-message {
    color: #faad14;
}

.level-dbug .log-message {
    color: #722ed1;
}

/* Toolbar Styles */
.toolbar {
    margin-bottom: 16px;
}

.toolbar-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
}

.toolbar-row:last-child {
    margin-bottom: 0;
}

/* Large screen: toolbar line display */
@media (min-width: 768px) {
    .toolbar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
    }

    .toolbar-row {
        margin-bottom: 0;
    }

    .toolbar-row:last-child {
        flex: 1;
        max-width: 300px;
    }
}

/* Statistical Content Styles */

.stats-content {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
}

.stats-numbers {
    display: flex;
    align-items: center;
    gap: 20px;
}

.stat-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 12px;
    background: #fafafa;
    border-radius: 6px;
    transition: all 0.2s;
}

.stat-item:hover {
    background: #f0f0f0;
}

.stat-item.success {
    color: #52c41a;
}

.stat-item.error {
    color: #ff4d4f;
}

.stat-item.neutral {
    color: #8c8c8c;
}

.stat-value {
    font-size: 18px;
    font-weight: 600;
    font-family: 'SF Mono', 'Monaco', monospace;
}

.stat-label {
    font-size: 12px;
    color: #8c8c8c;
}

/* Date Selector */
.stats-date-picker {
    width: 240px;
}

/* Response mode: small screen statistical panel vertical layout */
@media (max-width: 576px) {
    .stats-content {
        flex-direction: column;
        align-items: flex-start;
    }

    .stats-content .ant-divider {
        display: none;
    }

    .stats-numbers {
        margin-top: 8px;
    }
}

/* Response mode: moving log stack stack layout */
@media (max-width: 768px) {
    .stats-date-picker {
        width: 100%;
    }

    .log-container {
        padding: 8px;
        font-size: 11px;
    }

    .log-line {
        flex-direction: column;
        align-items: flex-start;
        gap: 2px;
        white-space: normal;
        word-break: break-all;
        padding: 6px 0;
    }

    .log-line:hover {
        white-space: normal;
    }

    .log-meta {
        flex-wrap: wrap;
    }

    .log-time {
        font-size: 10px;
    }

    .log-message {
        white-space: normal;
        word-break: break-all;
        overflow: visible;
    }
}
</style>
