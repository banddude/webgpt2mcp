<script setup>
import { ref, onMounted } from 'vue';
import { message } from 'ant-design-vue';
import { useSystemStore } from '@/stores/system';
import { useSettingsStore } from '@/stores/settings';
import {
    PoweroffOutlined,
    DeleteOutlined,
    FolderOutlined,
    StopOutlined,
    LoginOutlined,
} from '@ant-design/icons-vue';

const systemStore = useSystemStore();
const settingsStore = useSettingsStore();

const restarting = ref(false);

// Case Folders drawer
const instanceDrawerOpen = ref(false);
const selectedFolders = ref([]);

// Synchronising folder
const instanceFolders = ref([]);

// Workers List (for login mode selection))
const workers = ref([]);

// Confirm to restart the bullet window.
const restartConfirmVisible = ref(false);
const pendingRestartOptions = ref({});

// get workers List
const fetchWorkers = async () => {
    try {
        const res = await fetch('/admin/config/instances', {
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            const instances = await res.json();
            // from instances _Other Organiser workers
            const allWorkers = [];
            for (const inst of instances) {
                for (const w of (inst.workers || [])) {
                    allWorkers.push({ name: w.name, instance: inst.name });
                }
            }
            workers.value = allWorkers;
        }
    } catch (e) {
        console.error('get Workers List failed', e);
    }
};

// Show restart confirmation
const showRestartConfirm = (options = {}) => {
    pendingRestartOptions.value = options;
    restartConfirmVisible.value = true;
};

// Confirm restart
const confirmRestart = () => {
    restartConfirmVisible.value = false;
    handleRestart(pendingRestartOptions.value);
};

onMounted(() => {
    fetchWorkers();
});

// Submit the explicit restart command once; readiness is a separate manual read.
const handleRestart = async (options = {}) => {
    if (restarting.value) return;
    restarting.value = true;
    try {
        const accepted = await systemStore.restartService(options);
        if (accepted) message.info('Restart command sent. Please in「Status overview」Manually refresh inspection services.');
    } finally {
        restarting.value = false;
    }
};

// stop service
const handleStop = async () => {
    try {
        const success = await systemStore.stopService();
        if (success) {
            message.success('Service stopped');
        }
    } catch (e) {
        message.error('Stop Service Failed: ' + e.message);
    }
};

// clear cache
const handleClearCache = async () => {
    try {
        const res = await fetch('/admin/cache/clear', {
            method: 'POST',
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            message.success('Cache Folder Cleared');
        } else {
            message.error('Cleanup Failed');
        }
    } catch (e) {
        message.error('Request Failed: ' + e.message);
    }
};

// Open instance folder management drawer
const handleOpenInstanceDrawer = async () => {
    selectedFolders.value = [];
    instanceDrawerOpen.value = true;
    try {
        const res = await fetch('/admin/data-folders', {
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            instanceFolders.value = await res.json();
        }
    } catch (e) {
        message.error('Failed to fetch folder list');
    }
};

// Select/Synchronising folder
const handleFolderSelect = (name, checked) => {
    if (checked) {
        if (!selectedFolders.value.includes(name)) {
            selectedFolders.value.push(name);
        }
    } else {
        selectedFolders.value = selectedFolders.value.filter(n => n !== name);
    }
};

// Deletes the selected instance data
const handleDeleteSelectedFolders = async () => {
    if (selectedFolders.value.length === 0) {
        message.warning('Please select a folder to delete first');
        return;
    }

    try {
        const res = await fetch('/admin/data-folders/delete', {
            method: 'POST',
            headers: settingsStore.getHeaders(),
            body: JSON.stringify({ folders: selectedFolders.value })
        });

        if (res.ok) {
            message.success(`Deleted ${selectedFolders.value.length} Synchronising folder`);
            // Refresh List
            await handleOpenInstanceDrawer();
        } else {
            message.error('Failed to delete');
        }
    } catch (e) {
        message.error('Failed to delete request');
    }
};
</script>

<template>
    <a-layout style="background: transparent;">
        <!-- Project management block -->
        <a-card title="Project management" :bordered="false" style="width: 100%; margin-bottom: 10px;">
            <div style="display: flex; align-items: center; justify-content: space-between;">
                <div style="display: flex; align-items: center;">
                    <div style="margin-right: 16px;">
                        <div style="font-weight: 600; margin-bottom: 4px;">System service control</div>
                        <div style="font-size: 12px; color: #8c8c8c;">
                            Control the running state of the backend service (Restart or Stop)
                        </div>
                    </div>
                </div>
                <div>
                    <a-space>
                        <!-- Drop-down restart button -->
                        <a-dropdown-button type="primary" size="large" :loading="restarting" @click="showRestartConfirm()">
                            <PoweroffOutlined />
                            restart
                            <template #overlay>
                                <a-menu>
                                    <a-menu-item key="normal" @click="showRestartConfirm()">
                                        <PoweroffOutlined />
                                        Normal Restart
                                    </a-menu-item>
                                    <a-menu-divider />
                                    <a-menu-item key="login" @click="showRestartConfirm({ loginMode: true })">
                                        <LoginOutlined />
                                        Login Mode Restart
                                    </a-menu-item>
                                    <a-sub-menu v-if="workers.length > 1" key="login-worker" title="specified Worker login">
                                        <template #icon>
                                            <LoginOutlined />
                                        </template>
                                        <a-menu-item v-for="worker in workers" :key="worker.name"
                                            @click="showRestartConfirm({ loginMode: true, workerName: worker.name })">
                                            {{ worker.name }}
                                        </a-menu-item>
                                    </a-sub-menu>
                                </a-menu>
                            </template>
                        </a-dropdown-button>

                        <a-popconfirm ok-text="OK" cancel-text="Cancel" @confirm="handleStop" placement="topRight">
                            <template #title>
                                <div style="width: 240px;">
                                    <div style="font-weight: 500; margin-bottom: 4px;">Are you sure you want to stop the service??</div>
                                    <div style="font-size: 12px; color: #f5222d;">The service will be completely terminated and will need to be restarted manually.</div>
                                </div>
                            </template>
                            <a-button type="primary" danger size="large">
                                <template #icon>
                                    <StopOutlined />
                                </template>
                                stop
                            </a-button>
                        </a-popconfirm>
                    </a-space>
                </div>
            </div>
        </a-card>

        <!-- Restart confirmation mode box -->
        <a-modal v-model:open="restartConfirmVisible" title="Confirm restart" @ok="confirmRestart" ok-text="OK" cancel-text="Cancel"
            :width="400">
            <div style="padding: 12px 0;">
                <p v-if="!pendingRestartOptions.loginMode">Are you sure you want to restart the service??</p>
                <p v-else-if="pendingRestartOptions.workerName">
                    Make sure it's by<b>login mode</b>Restart service??<br />
                    <span style="color: #1890ff;">Initialize only Worker: {{ pendingRestartOptions.workerName }}</span>
                </p>
                <p v-else>Make sure it's by<b>login mode</b>Restart service??</p>
            </div>
        </a-modal>

        <!-- Cache Manager -->
        <a-card title="Cache Management" :bordered="false" style="width: 100%;">
            <a-row :gutter="[16, 16]">
                <!-- clear cache -->
                <a-col :xs="24" :md="12">
                    <a-card style="height: 100%;"
                        :body-style="{ display: 'flex', flexDirection: 'column', height: '100%' }">
                        <div style="flex: 1;">
                            <div style="display: flex; align-items: center; margin-bottom: 12px;">
                                <DeleteOutlined style="font-size: 24px; color: #1890ff; margin-right: 8px;" />
                                <div style="font-weight: 600; font-size: 16px;">Clear Cache Folder</div>
                            </div>
                            <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 16px;">
                                Temporary cache files that may be left during the cleanup project operation (e.g. pictures left in case of error)),<br>
                                It doesn't affect user data and configuration.<strong style="color: #ff4d4f;">Do not execute a task while running</strong>
                            </div>
                        </div>
                        <a-popconfirm title="Are you sure you want to clean the cache folder??" ok-text="OK" cancel-text="Cancel" @confirm="handleClearCache">
                            <a-button type="primary" block>
                                <template #icon>
                                    <DeleteOutlined />
                                </template>
                                clear cache
                            </a-button>
                        </a-popconfirm>
                    </a-card>
                </a-col>

                <!-- Remove instance data -->
                <a-col :xs="24" :md="12">
                    <a-card style="height: 100%;"
                        :body-style="{ display: 'flex', flexDirection: 'column', height: '100%' }">
                        <div style="flex: 1;">
                            <div style="display: flex; align-items: center; margin-bottom: 12px;">
                                <FolderOutlined style="font-size: 24px; color: #ff4d4f; margin-right: 8px;" />
                                <div style="font-weight: 600; font-size: 16px;">Remove instance data folder</div>
                            </div>
                            <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 16px;">
                                Remove user data folders for all browser examples,<br>
                                Including Cookie, Local storage, etc.,<strong style="color: #ff4d4f;">Please be careful.</strong>
                            </div>
                        </div>
                        <a-button danger block @click="handleOpenInstanceDrawer">
                            <template #icon>
                                <FolderOutlined />
                            </template>
                            Manage instance data
                        </a-button>
                    </a-card>
                </a-col>
            </a-row>
        </a-card>

        <!-- Case data folder management drawer -->
        <a-drawer v-model:open="instanceDrawerOpen" title="Manage instance data folders" placement="right" width="500">
            <div style="margin-bottom: 16px;">
                <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 12px;">
                    Select the instance data folder to delete, which cannot be restored after deletion, be careful
                </div>

                <!-- Folder List -->
                <a-list :data-source="instanceFolders" bordered>
                    <template #renderItem="{ item }">
                        <a-list-item>
                            <a-list-item-meta>
                                <template #title>
                                    <a-checkbox :checked="selectedFolders.includes(item.name)"
                                        @change="e => handleFolderSelect(item.name, e.target.checked)">
                                        {{ item.name }}
                                    </a-checkbox>
                                </template>
                                <template #description>
                                    <div style="font-size: 12px; margin-top: 4px;">
                                        <div>Path: {{ item.path }}</div>
                                        <div>Association Examples: {{ item.instance }}</div>
                                        <div>Size: {{ item.size }}</div>
                                    </div>
                                </template>
                            </a-list-item-meta>
                        </a-list-item>
                    </template>
                </a-list>
            </div>

            <!-- Bottom action button for drawers -->
            <template #footer>
                <div style="display: flex; justify-content: space-between; align-items: center;">
                    <div style="font-size: 12px; color: #8c8c8c;">
                        Selected {{ selectedFolders.length }} Folder
                    </div>
                    <div>
                        <a-button style="margin-right: 8px;" @click="instanceDrawerOpen = false">
                            Cancel
                        </a-button>
                        <a-popconfirm placement="topRight" ok-text="Delete" cancel-text="Cancel"
                            @confirm="handleDeleteSelectedFolders">
                            <template #title>
                                <div style="white-space: nowrap;">
                                    Make sure to delete the selected {{ selectedFolders.length }} A folder??
                                </div>
                            </template>
                            <a-button type="primary" danger :disabled="selectedFolders.length === 0">
                                Delete Selected
                            </a-button>
                        </a-popconfirm>
                    </div>
                </div>
            </template>
        </a-drawer>
    </a-layout>
</template>
