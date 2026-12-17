<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { useSettingsStore } from '@/stores/settings';
import {
    ReloadOutlined,
    DeleteOutlined,
    DownloadOutlined,
    EyeOutlined,
    CheckCircleOutlined,
    CloseCircleOutlined,
    ClockCircleOutlined,
    PictureOutlined,
    PlayCircleOutlined,
    FileTextOutlined,
    RocketOutlined,
    RedoOutlined,
    InboxOutlined,
    LoadingOutlined,
    CopyOutlined
} from '@ant-design/icons-vue';
import { message, Modal } from 'ant-design-vue';

const settingsStore = useSettingsStore();

// Data Status
const loading = ref(false);
const records = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(50);

// Filter Status
const dateRange = ref([]);
const statusFilter = ref('all');
const modelFilter = ref('');
const searchText = ref('');
const modelOptions = ref([]);

// Multiple Select Status
const selectedRowKeys = ref([]);
const selectedRows = ref([]);

// Statistical summary
const stats = ref({ total: 0, success: 0, failed: 0, avgDuration: 0 });

// The details drawer.
const drawerVisible = ref(false);
const currentRecord = ref(null);
const detailLoading = ref(false);

// Quick Preview Blast Window
const previewModalVisible = ref(false);
const previewContent = ref('');
const previewMediaType = ref('text'); // text, image, video
const previewMediaUrl = ref('');
const previewTitle = ref('Quick Preview');

// Media Data Cache (blob URLs)
const mediaCache = ref({});

// Send Request Relevant
const isMobile = ref(window.innerWidth <= 768);
let resizeHandler = null;

// Status Configuration
const statusConfig = {
    success: { color: '#52c41a', text: 'succeeded', icon: CheckCircleOutlined },
    failed: { color: '#ff4d4f', text: 'failed', icon: CloseCircleOutlined },
    pending: { color: '#faad14', text: 'Processing', icon: ClockCircleOutlined }
};

// Get History List
const fetchHistory = async () => {
    loading.value = true;
    try {
        const params = new URLSearchParams({
            page: page.value,
            pageSize: pageSize.value
        });

        if (statusFilter.value && statusFilter.value !== 'all') {
            params.append('status', statusFilter.value);
        }
        if (modelFilter.value) {
            params.append('model', modelFilter.value);
        }
        if (searchText.value) {
            params.append('search', searchText.value);
        }
        if (dateRange.value && dateRange.value.length === 2) {
            params.append('startDate', dateRange.value[0].format('YYYY-MM-DD'));
            params.append('endDate', dateRange.value[1].format('YYYY-MM-DD'));
        }

        const res = await fetch(`/admin/history?${params.toString()}`, {
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            const data = await res.json();
            records.value = data.items || [];
            total.value = data.total || 0;
            // Preload Thumbnail
            preloadThumbnails();
        }
    } catch (e) {
        message.error('Failed to access history');
    } finally {
        loading.value = false;
    }
};

// Append a thumbnail to the table
const preloadThumbnails = async () => {
    for (const record of records.value) {
        if (record.responseMedia && record.responseMedia.length > 0) {
            const media = record.responseMedia[0];
            if (media.localPath && media.status === 'downloaded') {
                await getMediaBlobUrl(media);
            }
        }
    }
};

// Access to statistical summaries
const fetchStats = async () => {
    try {
        const params = new URLSearchParams();
        if (dateRange.value && dateRange.value.length === 2) {
            params.append('startDate', dateRange.value[0].format('YYYY-MM-DD'));
            params.append('endDate', dateRange.value[1].format('YYYY-MM-DD'));
        }

        const res = await fetch(`/admin/history/stats?${params.toString()}`, {
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            stats.value = await res.json();
        }
    } catch (e) {
        console.error('Failed to get statistics', e);
    }
};

// Get Model List
const fetchModels = async () => {
    try {
        const res = await fetch('/admin/history/models', {
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            modelOptions.value = await res.json();
        }
    } catch (e) {
        console.error('Failed to fetch model list', e);
    }
};

// View Details
const viewDetail = async (record) => {
    drawerVisible.value = true;
    detailLoading.value = true;
    try {
        const res = await fetch(`/admin/history/${record.id}`, {
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            currentRecord.value = await res.json();
            // Media in Preload Details
            if (currentRecord.value.responseMedia) {
                for (const media of currentRecord.value.responseMedia) {
                    if (media.localPath && media.status === 'downloaded') {
                        await getMediaBlobUrl(media);
                    }
                }
            }
        }
    } catch (e) {
        message.error('Failed to get details');
    } finally {
        detailLoading.value = false;
    }
};

// Access to media Blob URL(With authentication)
const getMediaBlobUrl = async (media) => {
    if (!media.localPath) return null;

    const filename = media.localPath.split('/').pop();
    const cacheKey = filename;

    // Check Cache
    if (mediaCache.value[cacheKey]) {
        return mediaCache.value[cacheKey];
    }

    try {
        const res = await fetch(`/admin/history/media/${filename}`, {
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            const blob = await res.blob();
            const blobUrl = URL.createObjectURL(blob);
            mediaCache.value[cacheKey] = blobUrl;
            return blobUrl;
        }
    } catch (e) {
        console.error('Failed to access media', e);
    }
    return null;
};

// Fetch Cache blob URL
const getCachedMediaUrl = (media) => {
    if (!media || !media.localPath) return null;
    const filename = media.localPath.split('/').pop();
    return mediaCache.value[filename] || null;
};

// Try downloading media again
const retryMedia = async (recordId, mediaIndex) => {
    try {
        const res = await fetch(`/admin/history/${recordId}/retry-media`, {
            method: 'POST',
            headers: {
                ...settingsStore.getHeaders(),
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ mediaIndex })
        });

        if (res.ok) {
            message.success('Download succeeded');
            fetchHistory();
            if (currentRecord.value && currentRecord.value.id === recordId) {
                viewDetail(currentRecord.value);
            }
        } else {
            const data = await res.json();
            message.error(data.message || 'Download failed');
        }
    } catch (e) {
        message.error('Request Failed');
    }
};

// Delete Record
const deleteRecords = (ids) => {
    Modal.confirm({
        title: 'Confirm Delete',
        content: `Are you sure you want to delete this? ${ids.length} A note? An associated media file will also be deleted..`,
        okText: 'delete',
        okType: 'danger',
        cancelText: 'Cancel',
        async onOk() {
            try {
                const res = await fetch('/admin/history', {
                    method: 'DELETE',
                    headers: {
                        ...settingsStore.getHeaders(),
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ ids })
                });
                if (res.ok) {
                    message.success('Deletion succeeded');
                    clearSelection();
                    fetchHistory();
                    fetchStats();
                } else {
                    message.error('Failed to delete');
                }
            } catch (e) {
                message.error('Request Failed');
            }
        }
    });
};

// Delete by Date Range
const deleteByDateRange = () => {
    if (!dateRange.value || dateRange.value.length !== 2) {
        message.warning('Select the date range first');
        return;
    }

    Modal.confirm({
        title: 'Confirm Delete',
        content: `Confirm to Delete ${dateRange.value[0].format('YYYY-MM-DD')} to ${dateRange.value[1].format('YYYY-MM-DD')} All the records??`,
        okText: 'delete',
        okType: 'danger',
        cancelText: 'Cancel',
        async onOk() {
            try {
                const params = new URLSearchParams({
                    startDate: dateRange.value[0].format('YYYY-MM-DD'),
                    endDate: dateRange.value[1].format('YYYY-MM-DD')
                });
                const res = await fetch(`/admin/history?${params.toString()}`, {
                    method: 'DELETE',
                    headers: settingsStore.getHeaders()
                });
                if (res.ok) {
                    const data = await res.json();
                    message.success(`Deleted ${data.deleted} Article records`);
                    clearSelection();
                    fetchHistory();
                    fetchStats();
                } else {
                    message.error('Failed to delete');
                }
            } catch (e) {
                message.error('Request Failed');
            }
        }
    });
};

// Formatting Time
const formatTime = (timestamp) => {
    if (!timestamp) return '-';
    const date = new Date(timestamp);
    return date.toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
};

// Formatted time-consuming
const formatDuration = (ms) => {
    if (!ms) return '-';
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
};

// Interrupt Text
const truncateText = (text, maxLen = 120) => {
    if (!text) return '-';
    return text.length > maxLen ? text.substring(0, maxLen) + '...' : text;
};

// To judge if the response is media content.
const hasMedia = (record) => {
    return record.responseMedia && record.responseMedia.length > 0;
};

// Access to first media
const getFirstMedia = (record) => {
    if (!hasMedia(record)) return null;
    return record.responseMedia[0];
};

// Table Column Definitions
const columns = [
    {
        title: 'status',
        dataIndex: 'status',
        key: 'status',
        width: 70,
        align: 'center'
    },
    {
        title: 'Prompt',
        dataIndex: 'prompt',
        key: 'prompt',
        width: 200
    },
    {
        title: 'model',
        dataIndex: 'model_name',
        key: 'model_name',
        width: 150,
        ellipsis: true
    },
    {
        title: 'response',
        key: 'response',
        width: 220
    },
    {
        title: 'Media',
        key: 'media',
        width: 180,
        align: 'center'
    },
    {
        title: 'time',
        dataIndex: 'created_at',
        key: 'created_at',
        width: 100,
        customRender: ({ value }) => formatTime(value)
    },
    {
        title: 'Time-consuming',
        dataIndex: 'duration_ms',
        key: 'duration_ms',
        width: 60,
        align: 'right',
        customRender: ({ value }) => formatDuration(value)
    },
    {
        title: '',
        key: 'action',
        width: 100,
        align: 'center',
        fixed: 'right'
    }
];

// Listen to filter changes
watch([statusFilter, modelFilter, dateRange], () => {
    page.value = 1;
    fetchHistory();
    fetchStats();
});

// Search for tremors
let searchTimeout = null;
watch(searchText, () => {
    if (searchTimeout) clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
        page.value = 1;
        fetchHistory();
    }, 300);
});

// Page Break Change
const handleTableChange = (pagination) => {
    page.value = pagination.current;
    pageSize.value = pagination.pageSize;
    clearSelection();
    fetchHistory();
};

// Refresh
const handleRefresh = () => {
    fetchHistory();
    fetchModels();
};

// Quick Preview Response Contents
const previewResponse = async (record) => {
    previewModalVisible.value = true;
    previewMediaType.value = 'text';
    previewTitle.value = 'Response Preview';
    if (record.status === 'failed') {
        previewContent.value = record.error_message || 'unknown error';
    } else {
        previewContent.value = record.response_text || 'No response';
    }
};

// Quick Preview Prompt Contents
const previewPrompt = (record) => {
    previewModalVisible.value = true;
    previewMediaType.value = 'text';
    previewTitle.value = 'Prompt Preview';
    previewContent.value = record.prompt || 'No Content';
};

// Copy preview contents to clipboard
const copyPreviewContent = async () => {
    try {
        await navigator.clipboard.writeText(previewContent.value);
        message.success('Copyed to clipboard');
    } catch (e) {
        message.error('Copy Failed');
    }
};

// Quick Preview Media
const previewMedia = async (record) => {
    const media = getFirstMedia(record);
    if (!media) return;

    if (media.type === 'image') {
        previewMediaType.value = 'image';
    } else if (media.type === 'video') {
        previewMediaType.value = 'video';
    } else {
        previewMediaType.value = 'text';
        previewContent.value = media.originalUrl || 'No Preview';
        previewModalVisible.value = true;
        return;
    }

    if (media.status === 'downloaded') {
        const url = await getMediaBlobUrl(media);
        if (url) {
            previewMediaUrl.value = url;
            previewModalVisible.value = true;
        } else {
            message.error('Preview Loading Failed');
        }
    } else {
        previewContent.value = 'Media failed to download or download, please look for details and try again';
        previewMediaType.value = 'text';
        previewModalVisible.value = true;
    }
};

// Turns off the preview window
const closePreview = () => {
    previewModalVisible.value = false;
    previewContent.value = '';
    previewMediaUrl.value = '';
    previewMediaType.value = 'text';
    previewTitle.value = 'Quick Preview';
};

// Multiple selection of changes
const onSelectChange = (keys, rows) => {
    selectedRowKeys.value = keys;
    selectedRows.value = rows;
};

// Batch Delete Selection
const deleteSelected = () => {
    if (selectedRowKeys.value.length === 0) {
        message.warning('Please select the records to be deleted first.');
        return;
    }
    deleteRecords(selectedRowKeys.value);
};

// Empty Selection
const clearSelection = () => {
    selectedRowKeys.value = [];
    selectedRows.value = [];
};

// === Send request function ===

// Fetch the list of available models
onMounted(() => {
    resizeHandler = () => { isMobile.value = window.innerWidth <= 768; };
    window.addEventListener('resize', resizeHandler);
    fetchHistory();
    fetchStats();
    fetchModels();
});

onUnmounted(() => {
    if (resizeHandler) window.removeEventListener('resize', resizeHandler);
});
</script>

<template>
    <a-alert type="info" style="margin-bottom: 24px" message="ChatGPT sends use explicit CLI or MCP commands. Each send returns a conversation URL. Read that URL later only when requested." />


    <!-- Statistical summary -->
    <a-card title="Recording of requests" :bordered="false">
        <template #extra>
            <a-button type="link" danger size="small" @click="deleteByDateRange"
                :disabled="!dateRange || dateRange.length !== 2">
                <template #icon>
                    <DeleteOutlined />
                </template>
                Delete Selection
            </a-button>
        </template>

        <div class="stats-content">
            <a-range-picker v-model:value="dateRange" :format="'YYYY-MM-DD'" :placeholder="['Start date', 'End date']"
                size="small" class="stats-date-picker" />

            <a-divider type="vertical" style="height: 32px; margin: 0 16px" />

            <div class="stats-numbers">
                <div class="stat-item neutral">
                    <FileTextOutlined />
                    <span class="stat-value">{{ stats.total }}</span>
                    <span class="stat-label">Total</span>
                </div>
                <div class="stat-item success">
                    <CheckCircleOutlined />
                    <span class="stat-value">{{ stats.success }}</span>
                    <span class="stat-label">succeeded</span>
                </div>
                <div class="stat-item error">
                    <CloseCircleOutlined />
                    <span class="stat-value">{{ stats.failed }}</span>
                    <span class="stat-label">failed</span>
                </div>
                <div class="stat-item neutral">
                    <ClockCircleOutlined />
                    <span class="stat-value">{{ formatDuration(stats.avgDuration) }}</span>
                    <span class="stat-label">Average time-consuming</span>
                </div>
            </div>
        </div>
    </a-card>

    <!-- Historical records table -->
    <a-card :bordered="false" style="margin-top: 24px">
        <!-- Filter Toolbar -->
        <div class="toolbar">
            <div class="toolbar-row">
                <a-select v-model:value="statusFilter" class="toolbar-status-select" size="small" placeholder="status">
                    <a-select-option value="all">All Status</a-select-option>
                    <a-select-option value="success">succeeded</a-select-option>
                    <a-select-option value="failed">failed</a-select-option>
                    <a-select-option value="pending">Processing</a-select-option>
                </a-select>
                <a-select v-model:value="modelFilter" class="toolbar-model-select" size="small" placeholder="All models"
                    allow-clear show-search>
                    <a-select-option v-for="model in modelOptions" :key="model" :value="model">
                        {{ model }}
                    </a-select-option>
                </a-select>
                <a-button size="small" @click="handleRefresh">
                    <template #icon>
                        <ReloadOutlined />
                    </template>
                </a-button>
                <a-button v-if="selectedRowKeys.length > 0" type="primary" danger size="small" @click="deleteSelected">
                    <template #icon>
                        <DeleteOutlined />
                    </template>
                    Delete Selection ({{ selectedRowKeys.length }})
                </a-button>
            </div>
            <div class="toolbar-row">
                <a-input-search v-model:value="searchText" placeholder="Search Prompt or response to content" size="small"
                    allow-clear style="width: 100%;" />
            </div>
        </div>

        <!-- Table -->
        <a-table
            :columns="columns"
            :data-source="records"
            :loading="loading"
            :row-selection="{
                selectedRowKeys: selectedRowKeys,
                onChange: onSelectChange,
                columnWidth: 40
            }"
            :pagination="{
                current: page,
                pageSize: pageSize,
                total: total,
                showSizeChanger: true,
                showQuickJumper: true,
                showTotal: (total) => `Total ${total} Article`,
                pageSizeOptions: ['20', '50', '100', '200']
            }"
            row-key="id"
            size="small"
            :scroll="{ x: 1000 }"
            @change="handleTableChange"
        >
            <template #bodyCell="{ column, record }">
                <!-- Prompt Column: Support multiple rows, click popup preview -->
                <template v-if="column.key === 'prompt'">
                    <div class="multiline-text clickable" @click="previewPrompt(record)" title="Click to see full content">
                        {{ truncateText(record.prompt, 120) }}
                    </div>
                </template>

                <!-- Response column -->
                <template v-else-if="column.key === 'response'">
                    <div v-if="record.status === 'failed'" class="multiline-text error-text clickable"
                        @click="previewResponse(record)" title="Click to see full content">
                        {{ truncateText(record.error_message, 120) || 'error' }}
                    </div>
                    <div v-else class="multiline-text response-text clickable"
                        @click="previewResponse(record)" title="Click to see full content">
                        {{ truncateText(record.response_text, 120) || '-' }}
                    </div>
                </template>

                <!-- Media column: show thumbnails -->
                <template v-else-if="column.key === 'media'">
                    <div v-if="hasMedia(record)" class="media-thumb-cell" @click="previewMedia(record)" title="Click to see a large chart">
                        <template v-if="getFirstMedia(record).status === 'downloaded'">
                            <img
                                v-if="getFirstMedia(record).type === 'image'"
                                :src="getCachedMediaUrl(getFirstMedia(record))"
                                class="thumb-img"
                                loading="lazy"
                            />
                            <div v-else-if="getFirstMedia(record).type === 'video'" class="thumb-video">
                                <PlayCircleOutlined />
                            </div>
                        </template>
                        <div v-else class="thumb-placeholder">
                            <PictureOutlined v-if="getFirstMedia(record).type === 'image'" />
                            <PlayCircleOutlined v-else />
                        </div>
                        <span v-if="record.responseMedia.length > 1" class="media-count">
                            +{{ record.responseMedia.length - 1 }}
                        </span>
                    </div>
                    <span v-else class="no-media">-</span>
                </template>

                <!-- Status Bar -->
                <template v-else-if="column.key === 'status'">
                    <a-tag :color="statusConfig[record.status]?.color || '#8c8c8c'" size="small">
                        {{ statusConfig[record.status]?.text || record.status }}
                    </a-tag>
                </template>

                <!-- Operations Bar -->
                <template v-else-if="column.key === 'action'">
                    <a-space :size="0">

                        <a-tooltip title="Details">
                            <a-button type="link" size="small" @click="viewDetail(record)">
                                <template #icon>
                                    <EyeOutlined />
                                </template>
                            </a-button>
                        </a-tooltip>
                        <a-tooltip title="delete">
                            <a-button type="link" size="small" danger @click="deleteRecords([record.id])">
                                <template #icon>
                                    <DeleteOutlined />
                                </template>
                            </a-button>
                        </a-tooltip>
                    </a-space>
                </template>
            </template>
        </a-table>
    </a-card>

    <!-- The details drawer. -->
    <a-drawer v-model:open="drawerVisible" title="Details of request" placement="right" :width="isMobile? '100%': 700" :destroy-on-close="true">
        <a-spin :spinning="detailLoading">
            <template v-if="currentRecord">
                <!-- Basic information -->
                <a-descriptions :column="isMobile ? 1 : 2" size="small" bordered>
                    <a-descriptions-item label="request ID" :span="2">
                        <code>{{ currentRecord.id }}</code>
                    </a-descriptions-item>
                    <a-descriptions-item label="time">
                        {{ new Date(currentRecord.created_at).toLocaleString('zh-CN') }}
                    </a-descriptions-item>
                    <a-descriptions-item label="status">
                        <a-tag :color="statusConfig[currentRecord.status]?.color">
                            {{ statusConfig[currentRecord.status]?.text || currentRecord.status }}
                        </a-tag>
                    </a-descriptions-item>
                    <a-descriptions-item label="model" :span="2">
                        {{ currentRecord.model_name || currentRecord.model_id || '-' }}
                    </a-descriptions-item>
                    <a-descriptions-item label="Time-consuming">
                        {{ formatDuration(currentRecord.duration_ms) }}
                    </a-descriptions-item>
                    <a-descriptions-item label="Fluid">
                        {{ currentRecord.isStreaming? 'Yes.': 'Yes' }}
                    </a-descriptions-item>
                </a-descriptions>

                <!-- Prompt -->
                <a-divider orientation="left">Prompt</a-divider>
                <div class="content-box">
                    {{ currentRecord.prompt || 'None' }}
                </div>

                <!-- Enter a picture -->
                <template v-if="currentRecord.inputImages && currentRecord.inputImages.length > 0">
                    <a-divider orientation="left">Enter a picture</a-divider>
                    <div class="media-list">
                        <span v-for="(img, idx) in currentRecord.inputImages" :key="idx" class="media-item">
                            <a-tag>{{ img.split('/').pop() }}</a-tag>
                        </span>
                    </div>
                </template>

                <!-- Response content -->
                <a-divider orientation="left">Response content</a-divider>
                <div class="content-box" :class="{ 'error-box': currentRecord.status === 'failed' }">
                    <template v-if="currentRecord.status === 'failed'">
                        {{ currentRecord.error_message || 'unknown error' }}
                    </template>
                    <template v-else>
                        {{ currentRecord.response_text || 'No response' }}
                    </template>
                </div>

                <!-- Thinking process. -->
                <template v-if="currentRecord.reasoning_content">
                    <a-divider orientation="left">Thinking process.</a-divider>
                    <div class="content-box reasoning-box">
                        {{ currentRecord.reasoning_content }}
                    </div>
                </template>

                <!-- Media content -->
                <template v-if="currentRecord.responseMedia && currentRecord.responseMedia.length > 0">
                    <a-divider orientation="left">Media content ({{ currentRecord.responseMedia.length }})</a-divider>
                    <div class="media-gallery-large">
                        <div v-for="(media, idx) in currentRecord.responseMedia" :key="idx" class="media-card-large">
                            <div class="media-preview-large">
                                <template v-if="media.status === 'downloaded' && getCachedMediaUrl(media)">
                                    <img v-if="media.type === 'image'" :src="getCachedMediaUrl(media)" alt="generated image" />
                                    <video v-else-if="media.type === 'video'" :src="getCachedMediaUrl(media)" controls />
                                </template>
                                <template v-else>
                                    <div class="media-placeholder-large">
                                        <PictureOutlined v-if="media.type === 'image'" />
                                        <PlayCircleOutlined v-else-if="media.type === 'video'" />
                                        <FileTextOutlined v-else />
                                        <div class="media-status">
                                            <a-tag v-if="media.status === 'failed'" color="red">Download failed</a-tag>
                                            <a-tag v-else-if="media.status === 'external'" color="blue">External link</a-tag>
                                            <a-tag v-else-if="media.status === 'pending'" color="orange">Pending download</a-tag>
                                        </div>
                                        <a-button v-if="media.status === 'failed'" type="primary" size="small"
                                            @click="retryMedia(currentRecord.id, idx)">
                                            <template #icon>
                                                <ReloadOutlined />
                                            </template>
                                            Retry Download
                                        </a-button>
                                    </div>
                                </template>
                            </div>
                        </div>
                    </div>
                </template>
            </template>
        </a-spin>
    </a-drawer>

    <!-- Quick Preview Blast Window -->
    <a-modal
        v-model:open="previewModalVisible"
        :footer="null"
        :width="isMobile ? '95%' : (previewMediaType === 'image' || previewMediaType === 'video' ? '90%' : '70%')"
        centered
        @cancel="closePreview"
    >
        <template #title>
            <div style="display: flex; align-items: center; gap: 8px;">
                <span>{{ previewTitle }}</span>
                <a-button v-if="previewMediaType === 'text'" type="text" size="small" @click="copyPreviewContent">
                    <template #icon><CopyOutlined /></template>
                    Copy the full text
                </a-button>
            </div>
        </template>
        <div v-if="previewMediaType === 'text'" class="preview-text-content">
            {{ previewContent }}
        </div>
        <div v-else-if="previewMediaType === 'image'" class="preview-image-content">
            <img :src="previewMediaUrl" alt="Preview Pictures" />
        </div>
        <div v-else-if="previewMediaType === 'video'" class="preview-video-content">
            <video :src="previewMediaUrl" controls autoplay />
        </div>
    </a-modal>
</template>

<style scoped>
/* Image upload area height control */
.send-upload-area :deep(.ant-upload-drag) {
    height: calc(100% - 20px);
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

/* Toolbar Styles */
.toolbar {
    margin-bottom: 16px;
}

.toolbar-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
}

.toolbar-row:last-child {
    margin-bottom: 0;
}

/* Toolbar select Default width */
.toolbar-status-select {
    width: 100px;
}

.toolbar-model-select {
    width: 200px;
}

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

/* Styles in Tables */
.error-text {
    color: #ff4d4f;
    font-size: 12px;
}

.response-text {
    font-size: 12px;
    color: #595959;
}

/* Multiline Text */
.multiline-text {
    font-size: 12px;
    line-height: 1.5;
    max-height: 54px;  /* Approximately 3 Okay. */
    overflow: hidden;
    word-break: break-all;
}

.multiline-text.clickable {
    cursor: pointer;
    padding: 4px;
    margin: -4px;
    border-radius: 4px;
    transition: background 0.2s;
}

.multiline-text.clickable:hover {
    background: #f0f0f0;
}

.no-media {
    color: #bfbfbf;
}

/* Table Row Altitude Large Thumbnail */
:deep(.ant-table-tbody > tr > td) {
    vertical-align: middle;
}

/* List Thumbnail - 160x160 */
.media-thumb-cell {
    position: relative;
    width: 160px;
    height: 160px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 8px auto;
}

.thumb-img {
    width: 160px;
    height: 160px;
    object-fit: cover;
    border-radius: 4px;
    border: 1px solid #f0f0f0;
}

.thumb-video {
    width: 160px;
    height: 160px;
    background: #000;
    border-radius: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    font-size: 28px;
}

.thumb-placeholder {
    width: 160px;
    height: 160px;
    background: #fafafa;
    border: 1px dashed #d9d9d9;
    border-radius: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #bfbfbf;
    font-size: 24px;
}

.media-count {
    position: absolute;
    bottom: 4px;
    right: 4px;
    background: rgba(0, 0, 0, 0.6);
    color: #fff;
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 3px;
}

/* Content Box Styles */
.content-box {
    background: #fafafa;
    border: 1px solid #f0f0f0;
    border-radius: 4px;
    padding: 12px;
    font-family: 'Consolas', 'Monaco', monospace;
    font-size: 13px;
    white-space: pre-wrap;
    word-break: break-all;
    max-height: 600px;
    overflow-y: auto;
}

.content-box.error-box {
    color: #ff4d4f;
    background: #fff2f0;
    border-color: #ffccc7;
}

.content-box.reasoning-box {
    background: #f6ffed;
    border-color: #b7eb8f;
    color: #389e0d;
}

/* Details Page Media Styles - Bigger size */
.media-gallery-large {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

.media-card-large {
    border: 1px solid #f0f0f0;
    border-radius: 8px;
    overflow: hidden;
    background: #fafafa;
}

.media-preview-large {
    width: 100%;
    min-height: 300px;
    max-height: 500px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #f5f5f5;
}

.media-preview-large img {
    max-width: 100%;
    max-height: 500px;
    object-fit: contain;
}

.media-preview-large video {
    max-width: 100%;
    max-height: 500px;
}

.media-placeholder-large {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: #bfbfbf;
    gap: 12px;
    padding: 40px;
    font-size: 48px;
}

.media-status {
    font-size: 14px;
}

/* Media List */
.media-list {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}

/* Preview of the contents of the bullet window */
.preview-text-content {
    background: #fafafa;
    border: 1px solid #f0f0f0;
    border-radius: 4px;
    padding: 16px;
    font-family: 'Consolas', 'Monaco', monospace;
    font-size: 14px;
    white-space: pre-wrap;
    word-break: break-all;
    max-height: 60vh;
    overflow-y: auto;
    line-height: 1.6;
}

.preview-image-content {
    display: flex;
    justify-content: center;
    align-items: center;
    min-height: 200px;
}

.preview-image-content img {
    max-width: 100%;
    max-height: 70vh;
    object-fit: contain;
    border-radius: 4px;
}

.preview-video-content {
    display: flex;
    justify-content: center;
    align-items: center;
}

.preview-video-content video {
    max-width: 100%;
    max-height: 70vh;
    border-radius: 4px;
}

/* Size of Image Uploading Area */
.send-upload-area {
    flex: 0 0 280px;
    min-width: 200px;
}

/* Date Selector */
.stats-date-picker {
    width: 240px;
}

/* Response - tablet and below */
@media (max-width: 768px) {
    .send-upload-area {
        flex: 1 1 100% !important;
        min-width: 0 !important;
    }

    .stats-date-picker {
        width: 100%;
    }

    .media-thumb-cell {
        width: 80px;
        height: 80px;
    }

    .thumb-img {
        width: 80px;
        height: 80px;
    }

    .thumb-video {
        width: 80px;
        height: 80px;
        font-size: 20px;
    }

    .thumb-placeholder {
        width: 80px;
        height: 80px;
        font-size: 18px;
    }

    .toolbar {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
    }

    .toolbar-row {
        flex-wrap: nowrap;
        margin-bottom: 0;
        gap: 4px;
    }

    .toolbar-row:last-child {
        flex: 1;
        min-width: 100px;
    }

    .toolbar-status-select {
        width: 80px !important;
    }

    .toolbar-model-select {
        width: 100px !important;
    }

    .stat-value {
        font-size: 14px;
    }

    .stat-item {
        padding: 2px 8px;
    }

    .content-box {
        max-height: 400px;
        font-size: 12px;
        padding: 8px;
    }

    .media-preview-large {
        min-height: 200px;
        max-height: 350px;
    }
}

/* Response - Cell phone. */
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
        flex-wrap: wrap;
        gap: 8px;
    }

    .stat-item {
        padding: 2px 6px;
        gap: 4px;
    }

    .stat-value {
        font-size: 13px;
    }

    .stat-label {
        font-size: 11px;
    }
}
</style>
