<script setup>
import { ref, onMounted, computed } from 'vue';
import { useSettingsStore } from '@/stores/settings';
import { Modal } from 'ant-design-vue';

const settingsStore = useSettingsStore();

// Get Initial Data
onMounted(async () => {
    await Promise.all([
        settingsStore.fetchWorkerConfig(),
        settingsStore.fetchAdaptersMeta()
    ]);
});

// Computation Properties: Adaptor Options (includes) merge)
const adapterOptions = computed(() => {
    const options = settingsStore.adaptersMeta.map(a => ({
        label: a.displayName || a.id,
        value: a.id
    }));
    // Yes, sir. Merge Option in first position
    if (!options.find(o => o.value === 'merge')) {
        options.unshift({ label: 'Merge(aggregation mode)', value: 'merge' });
    }
    return options;
});

// Computable Properties: Aggregable adapter options (not contained) merge, Avoiding the trap.)
const mergeableAdapterOptions = computed(() => {
    return settingsStore.adaptersMeta
        .filter(a => a.id !== 'merge')
        .map(a => ({
            label: a.displayName || a.id,
            value: a.id
        }));
});

// Auxiliary function: Based on adapter ID get displayName
const getAdapterDisplayName = (id) => {
    if (id === 'merge') return 'Merge(aggregation mode)';
    const adapter = settingsStore.adaptersMeta.find(a => a.id === id);
    return adapter?.displayName || id;
};

// Examples List Table Column Definitions
const columns = [
    {
        title: 'Example Name',
        dataIndex: 'name',
        key: 'name',
    },
    {
        title: 'Worker count',
        dataIndex: 'workerCount',
        key: 'workerCount',
    },
    {
        title: 'proxy',
        dataIndex: 'proxy',
        key: 'proxy',
    },
    {
        title: 'Data Tags',
        key: 'userDataMark',
        dataIndex: 'userDataMark',
    },
    {
        title: 'Operation',
        key: 'action',
    },
];

// Example List Data (from Store get)
const instanceData = computed({
    get: () => settingsStore.workerConfig,
    set: (val) => { settingsStore.workerConfig = val; }
});

// Retrieving the unique identifier of the example (priority) id, Use it if you don't have it. name)
const getInstanceKey = (inst) => inst.id || inst.name;

// Batch Selection
const selectedRowKeys = ref([]);
const rowSelection = computed(() => ({
    selectedRowKeys: selectedRowKeys.value,
    onChange: (keys) => { selectedRowKeys.value = keys; }
}));

// Batch Proxy Settings
const batchProxyVisible = ref(false);
const batchProxyForm = ref({
    proxy: true,
    proxyType: 'socks5',
    proxyHost: '',
    proxyPort: 1080,
    proxyAuth: false,
    proxyUsername: '',
    proxyPassword: ''
});

const openBatchProxy = () => {
    batchProxyForm.value = {
        proxy: true,
        proxyType: 'socks5',
        proxyHost: '',
        proxyPort: 1080,
        proxyAuth: false,
        proxyUsername: '',
        proxyPassword: ''
    };
    batchProxyVisible.value = true;
};

const handleBatchProxySave = async () => {
    const newList = (instanceData.value || []).map(inst => {
        if (!selectedRowKeys.value.includes(getInstanceKey(inst))) return inst;
        return {
            ...inst,
            proxy: batchProxyForm.value.proxy ? {
                enable: true,
                type: batchProxyForm.value.proxyType,
                host: batchProxyForm.value.proxyHost,
                port: batchProxyForm.value.proxyPort,
                auth: batchProxyForm.value.proxyAuth,
                username: batchProxyForm.value.proxyUsername,
                password: batchProxyForm.value.proxyPassword
            } : null
        };
    });
    const success = await settingsStore.saveWorkerConfig(newList);
    if (success) {
        batchProxyVisible.value = false;
        selectedRowKeys.value = [];
    }
};

// Batch Delete
const handleBatchDelete = () => {
    Modal.confirm({
        title: 'Batch deletion instance',
        content: `Make sure to delete the selected ${selectedRowKeys.value.length} An example? This operation is irrevocable.`,
        okText: 'delete',
        okType: 'danger',
        cancelText: 'Cancel',
        async onOk() {
            const newList = (instanceData.value || []).filter(
                inst => !selectedRowKeys.value.includes(getInstanceKey(inst))
            );
            const success = await settingsStore.saveWorkerConfig(newList);
            if (success) {
                selectedRowKeys.value = [];
            }
        }
    });
};

// States of the drawer
const drawerOpen = ref(false);
const editingInstance = ref(null);

// Edit Form Data
const editForm = ref({
    name: '',
    userDataMark: '',
    proxy: false,
    proxyType: 'socks5',
    proxyHost: '',
    proxyPort: 1080,
    proxyAuth: false,
    proxyUsername: '',
    proxyPassword: '',
    workers: []
});

// Create instance
const handleCreateInstance = () => {
    editingInstance.value = null; // null_Other Organiser
    const randomSuffix = Math.random().toString(36).substring(2, 7);
    // Reset Form to Default
    editForm.value = {
        name: `instance-${(instanceData.value || []).length + 1}-${randomSuffix}`,
        userDataMark: '',
        proxy: false,
        proxyType: 'socks5',
        proxyHost: '',
        proxyPort: 1080,
        proxyAuth: false,
        proxyUsername: '',
        proxyPassword: '',
        workers: []
    };
    drawerOpen.value = true;
};

// Edit instance
const handleEdit = (record) => {
    editingInstance.value = record;
    // Fill Form Data
    editForm.value = {
        name: record.name,
        userDataMark: record.userDataMark || '',
        proxy: record.proxy ? true : false,
        proxyType: record.proxy?.type || 'socks5',
        proxyHost: record.proxy?.host || '',
        proxyPort: record.proxy?.port || 1080,
        proxyAuth: record.proxy?.auth || false,
        proxyUsername: record.proxy?.username || '',
        proxyPassword: record.proxy?.password || '',
        workers: record.workers ? [...record.workers] : []
    };
    // Compatible for front-end presentations proxy Boolean value
    if (record.proxy === null || record.proxy === undefined) {
        editForm.value.proxy = false;
    }
    drawerOpen.value = true;
};

// Remove instance
const handleDelete = async (record) => {
    const key = getInstanceKey(record);
    const newList = instanceData.value.filter(item => getInstanceKey(item) !== key);
    await settingsStore.saveWorkerConfig(newList);
};

// Save Edit
const handleSaveEdit = async () => {
    // Build object structure to save
    const instanceToSave = {
        name: editForm.value.name,
        userDataMark: editForm.value.userDataMark,
        workers: editForm.value.workers,
        // If the proxy is enabled, build the proxy object, otherwise it is null
        proxy: editForm.value.proxy ? {
            enable: true,
            type: editForm.value.proxyType,
            host: editForm.value.proxyHost,
            port: editForm.value.proxyPort,
            auth: editForm.value.proxyAuth,
            username: editForm.value.proxyUsername,
            password: editForm.value.proxyPassword
        } : null
    };

    let newList = [...(instanceData.value || [])];
    if (editingInstance.value === null) {
        // Create
        newList.push(instanceToSave);
    } else {
        // Update - Find with Unique ID
        const editingKey = getInstanceKey(editingInstance.value);
        const index = newList.findIndex(item => getInstanceKey(item) === editingKey);
        if (index > -1) {
            newList[index] = instanceToSave;
        }
    }

    const success = await settingsStore.saveWorkerConfig(newList);
    if (success) {
        drawerOpen.value = false;
    }
};

// Editing Worker Index
const editingWorkerIndex = ref(-1);
const workerFormVisible = ref(false);
const workerForm = ref({
    name: '',
    type: 'lmarena',
    mergeTypes: [],
    mergeMonitor: ''
});

// Add Worker
const handleAddWorker = () => {
    editingWorkerIndex.value = -1;
    const randomSuffix = Math.random().toString(36).substring(2, 7);
    workerForm.value = {
        name: `worker-${editForm.value.workers.length + 1}-${randomSuffix}`,
        type: 'lmarena',
        mergeTypes: [],
        mergeMonitor: ''
    };
    workerFormVisible.value = true;
};

// Edit Worker
const handleEditWorker = (index) => {
    editingWorkerIndex.value = index;
    const worker = editForm.value.workers[index];
    workerForm.value = {
        name: worker.name,
        type: worker.type,
        mergeTypes: worker.mergeTypes ? [...worker.mergeTypes] : [],
        mergeMonitor: worker.mergeMonitor || ''
    };
    workerFormVisible.value = true;
};

// Save Worker configuration
const handleSaveWorker = () => {
    if (editingWorkerIndex.value === -1) {
        // Add
        editForm.value.workers.push({ ...workerForm.value });
    } else {
        // Edit
        editForm.value.workers[editingWorkerIndex.value] = { ...workerForm.value };
    }
    workerFormVisible.value = false;
};

// delete Worker
const handleRemoveWorker = (index) => {
    editForm.value.workers.splice(index, 1);
};
</script>

<template>
    <a-layout style="background: transparent;">
        <a-card :bordered="false" style="width: 100%;">
            <!-- Card title and creation button -->
            <template #title>
                <div style="display: flex; justify-content: space-between; align-items: center;">
                    <span>Examples List</span>
                    <a-space>
                        <a-button v-if="selectedRowKeys.length > 0" @click="openBatchProxy">
                            Batch Settings Agent ({{ selectedRowKeys.length }})
                        </a-button>
                        <a-button v-if="selectedRowKeys.length > 0" danger @click="handleBatchDelete">
                            Batch Delete ({{ selectedRowKeys.length }})
                        </a-button>
                        <a-button type="primary" @click="handleCreateInstance">
                            Create instance
                        </a-button>
                    </a-space>
                </div>
            </template>

            <!-- Example Table -->
            <a-table :columns="columns" :data-source="instanceData" :pagination="false"
                :row-selection="rowSelection" :row-key="record => record.id || record.name">
                <template #bodyCell="{ column, record }">
                    <!-- Example Name -->
                    <template v-if="column.key === 'name'">
                        <a>{{ record.name }}</a>
                    </template>

                    <!-- Worker count -->
                    <template v-else-if="column.key === 'workerCount'">
                        {{ record.workers ? record.workers.length : 0 }}
                    </template>

                    <!-- Proxy Status -->
                    <template v-else-if="column.key === 'proxy'">
                        <a-tag :color="record.proxy ? 'green' : 'default'">
                            {{ record.proxy? 'enabled': 'Not enabled' }}
                        </a-tag>
                    </template>

                    <!-- Operations Bar -->
                    <template v-else-if="column.key === 'action'">
                        <span>
                            <a @click="handleEdit(record)">Edit</a>
                            <a-divider type="vertical" />
                            <a style="color: #ff4d4f" @click="handleDelete(record)">delete</a>
                        </span>
                    </template>
                </template>
            </a-table>
        </a-card>

        <!-- Edit/Create drawer -->
        <a-drawer v-model:open="drawerOpen"
:title="editingInstance === null? 'Create instance': `Edit instance - ${editingInstance.name}`" placement="right" width="500">
            <div style="margin-bottom: 24px;">
                <!-- Example Name -->
                <div style="margin-bottom: 16px;">
                    <div style="font-weight: 600; margin-bottom: 4px;">Example Name</div>
                    <div style="font-size: 12px; color: #ff4d4f; margin-bottom: 8px;">
                        * The name must be unique and not repeatable.
                    </div>
                    <a-input v-model:value="editForm.name" placeholder="Please enter an instance name" />
                </div>

                <!-- Data Tags -->
                <div style="margin-bottom: 16px;">
                    <div style="font-weight: 600; margin-bottom: 4px;">Data Tags</div>
                    <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                        Name of the folder used to distinguish between case data storage (userDataMark)
                    </div>
                    <a-input v-model:value="editForm.userDataMark" placeholder="Please enter data tags, for example: main-gemini" />
                </div>

                <!-- Proxy Settings (Collapse Panel)) -->
                <div style="margin-bottom: 16px;">
                    <a-collapse>
                        <a-collapse-panel key="proxy" header="Proxy Settings">
                            <!-- Whether to Enable Proxy -->
                            <div style="margin-bottom: 16px;">
                                <a-switch v-model:checked="editForm.proxy" />
                                <span style="margin-left: 8px;">
                                    {{ editForm.proxy? 'Enabled Proxy': 'No proxy enabled' }}
                                </span>
                            </div>

                            <!-- Proxy Type -->
                            <div style="margin-bottom: 16px;" v-if="editForm.proxy">
                                <div style="font-weight: 600; margin-bottom: 8px;">Proxy Type</div>
                                <a-segmented v-model:value="editForm.proxyType" block :options="[
                                    { label: 'SOCKS5', value: 'socks5' },
                                    { label: 'HTTP', value: 'http' }
                                ]" style="width: 100%" />
                            </div>

                            <!-- Server Address -->
                            <div style="margin-bottom: 16px;" v-if="editForm.proxy">
                                <div style="font-weight: 600; margin-bottom: 8px;">Server Address</div>
                                <a-input v-model:value="editForm.proxyHost" placeholder="e.g.: 127.0.0.1" />
                            </div>

                            <!-- port -->
                            <div style="margin-bottom: 16px;" v-if="editForm.proxy">
                                <div style="font-weight: 600; margin-bottom: 8px;">port</div>
                                <a-input-number v-model:value="editForm.proxyPort" :min="1" :max="65535"
                                    style="width: 100%" placeholder="e.g.: 1080" />
                            </div>

                            <!-- Whether authentication is required -->
                            <div style="margin-bottom: 16px;" v-if="editForm.proxy">
                                <div style="font-weight: 600; margin-bottom: 8px;">Organisation</div>
                                <a-switch v-model:checked="editForm.proxyAuth" />
                                <span style="margin-left: 8px;">
                                    {{ editForm.proxyAuth? 'Authentication required': 'No authentication required' }}
                                </span>
                            </div>

                            <!-- Username -->
                            <div style="margin-bottom: 16px;" v-if="editForm.proxy && editForm.proxyAuth">
                                <div style="font-weight: 600; margin-bottom: 8px;">Username</div>
                                <a-input v-model:value="editForm.proxyUsername" placeholder="Please enter a username" />
                            </div>

                            <!-- Password -->
                            <div style="margin-bottom: 16px;" v-if="editForm.proxy && editForm.proxyAuth">
                                <div style="font-weight: 600; margin-bottom: 8px;">Password</div>
                                <a-input-password v-model:value="editForm.proxyPassword" placeholder="Please enter the password." />
                            </div>
                        </a-collapse-panel>
                    </a-collapse>
                </div>

                <!-- Worker List -->
                <div>
                    <div
                        style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <div style="font-weight: 600;">Worker List</div>
                        <a-button size="small" type="primary" @click="handleAddWorker">
                            Add Worker
                        </a-button>
                    </div>
                    <a-list bordered :data-source="editForm.workers" style="margin-top: 8px;">
                        <template #renderItem="{ item, index }">
                            <a-list-item>
                                <template #actions>
                                    <a @click="handleEditWorker(index)">Edit</a>
                                    <a style="color: #ff4d4f" @click="handleRemoveWorker(index)">delete</a>
                                </template>
                                <div>
                                    <div style="font-weight: 600;">{{ item.name }}</div>
                                    <div style="font-size: 12px; color: #8c8c8c;">
                                        type: {{ getAdapterDisplayName(item.type) }}
                                        <span v-if="item.type === 'merge'">
                                            | Aggregation: {{ item.mergeTypes?.map(getAdapterDisplayName).join(', ') || 'None' }}
                                            <span v-if="item.mergeMonitor">
                                                | monitoring: {{ getAdapterDisplayName(item.mergeMonitor) }}
                                            </span>
                                        </span>
                                    </div>
                                </div>
                            </a-list-item>
                        </template>
                    </a-list>
                </div>
            </div>

            <!-- Save button at bottom of drawer -->
            <template #footer>
                <div style="text-align: right;">
                    <a-button style="margin-right: 8px" @click="drawerOpen = false">Cancel</a-button>
                    <a-button type="primary" @click="handleSaveEdit">Save</a-button>
                </div>
            </template>
        </a-drawer>

        <!-- Worker Configure Model Boxes -->
        <a-modal v-model:open="workerFormVisible" :title="editingWorkerIndex === -1? 'Add Worker': 'Edit Worker'"
            okText="OK" cancelText="Cancel" @ok="handleSaveWorker">
            <div style="margin-bottom: 16px;">
                <div style="font-weight: 600; margin-bottom: 4px;">Worker name</div>
                <div style="font-size: 12px; color: #ff4d4f; margin-bottom: 8px;">
                    * The name must be unique and not repeatable.
                </div>
                <a-input v-model:value="workerForm.name" placeholder="e.g.: default" />
            </div>

            <div style="margin-bottom: 16px;">
                <div style="font-weight: 600; margin-bottom: 8px;">Adapter Type</div>
                <a-select v-model:value="workerForm.type" style="width: 100%" :options="adapterOptions" />
            </div>

            <!-- Merge Mode Extra Configuration -->
            <template v-if="workerForm.type === 'merge'">
                <div style="margin-bottom: 16px;">
                    <div style="font-weight: 600; margin-bottom: 4px;">Aggregation Type</div>
                    <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                        Select the backend adapter to aggregate (multi-optional))
                    </div>
                    <a-select v-model:value="workerForm.mergeTypes" mode="multiple" style="width: 100%"
                        placeholder="Select the adapter to aggregate" :options="mergeableAdapterOptions">
                    </a-select>
                </div>

                <div style="margin-bottom: 16px;">
                    <div style="font-weight: 600; margin-bottom: 4px;">Free Monitor Backend</div>
                    <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                        Backend for hang-up monitoring during free time (optional))
                    </div>
                    <a-select v-model:value="workerForm.mergeMonitor" style="width: 100%" placeholder="Select Monitor Backend (to leave empty))"
                        allow-clear>
                        <a-select-option value="">None</a-select-option>
                        <a-select-option v-for="type in workerForm.mergeTypes" :key="type" :value="type">
                            {{ getAdapterDisplayName(type) }}
                        </a-select-option>
                    </a-select>
                </div>
            </template>
        </a-modal>

        <!-- Batch Proxy Model Box -->
        <a-modal v-model:open="batchProxyVisible" title="Batch Settings Agent" okText="OK" cancelText="Cancel"
            @ok="handleBatchProxySave">
            <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 16px;">
                Selected {{ selectedRowKeys.length }} One instance flat setup agent
            </div>
            <div style="margin-bottom: 16px;">
                <a-switch v-model:checked="batchProxyForm.proxy" />
                <span style="margin-left: 8px;">
                    {{ batchProxyForm.proxy? 'Enable Proxy': 'Disable Proxy' }}
                </span>
            </div>

            <template v-if="batchProxyForm.proxy">
                <div style="margin-bottom: 16px;">
                    <div style="font-weight: 600; margin-bottom: 8px;">Proxy Type</div>
                    <a-segmented v-model:value="batchProxyForm.proxyType" block :options="[
                        { label: 'SOCKS5', value: 'socks5' },
                        { label: 'HTTP', value: 'http' }
                    ]" style="width: 100%" />
                </div>

                <div style="margin-bottom: 16px;">
                    <div style="font-weight: 600; margin-bottom: 8px;">Server Address</div>
                    <a-input v-model:value="batchProxyForm.proxyHost" placeholder="e.g.: 127.0.0.1" />
                </div>

                <div style="margin-bottom: 16px;">
                    <div style="font-weight: 600; margin-bottom: 8px;">port</div>
                    <a-input-number v-model:value="batchProxyForm.proxyPort" :min="1" :max="65535"
                        style="width: 100%" placeholder="e.g.: 1080" />
                </div>

                <div style="margin-bottom: 16px;">
                    <div style="font-weight: 600; margin-bottom: 8px;">Organisation</div>
                    <a-switch v-model:checked="batchProxyForm.proxyAuth" />
                    <span style="margin-left: 8px;">
                        {{ batchProxyForm.proxyAuth? 'Authentication required': 'No authentication required' }}
                    </span>
                </div>

                <div style="margin-bottom: 16px;" v-if="batchProxyForm.proxyAuth">
                    <div style="font-weight: 600; margin-bottom: 8px;">Username</div>
                    <a-input v-model:value="batchProxyForm.proxyUsername" placeholder="Please enter a username" />
                </div>

                <div style="margin-bottom: 16px;" v-if="batchProxyForm.proxyAuth">
                    <div style="font-weight: 600; margin-bottom: 8px;">Password</div>
                    <a-input-password v-model:value="batchProxyForm.proxyPassword" placeholder="Please enter the password." />
                </div>
            </template>
        </a-modal>
    </a-layout>
</template>
