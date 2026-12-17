<script setup>
import { onMounted, reactive } from 'vue';
import { useSettingsStore } from '@/stores/settings';
import { Modal, message } from 'ant-design-vue';

const settingsStore = useSettingsStore();

// Form data
const formData = reactive({
    port: 5173,
    authToken: '',
    logLevel: 'info'
});

onMounted(async () => {
    await settingsStore.fetchServerConfig();
    Object.assign(formData, settingsStore.serverConfig);
});

// Actual saving logic
const doSave = async () => {
    await settingsStore.saveServerConfig(formData);
};

// Save Settings (Take check and confirm the bullet window.)
const handleSave = async () => {
    // Frontend Validation:Token Length in 1-9 Timetips between
    if (formData.authToken && formData.authToken.length > 0 && formData.authToken.length < 10) {
        message.error('Supervisory authority Token If setup must at least 10 character, or leave empty');
        return;
    }

    // Token Eject confirmation box when left blank
    if (!formData.authToken) {
        Modal.confirm({
            title: 'Security Warning',
            content: 'Leaving the token empty means the API and WebUI will not require authentication. Do not use this configuration on a public network. Continue?',
            okText: 'Leave empty',
            okType: 'danger',
            cancelText: 'Cancel',
            onOk: doSave
        });
        return;
    }

    // Normal Save
    await doSave();
};
</script>

<template>
    <a-layout style="background: transparent;">
        <a-card title="Server Settings" :bordered="false" style="width: 100%;">
            <!-- 4 Miyagi sheet layout -->
            <a-row :gutter="[16, 16]">
                <!-- Listen Port -->
                <a-col :xs="24" :md="12">
                    <div style="margin-bottom: 8px;">
                        <div style="font-weight: 600; margin-bottom: 4px;">Listen Port</div>
                        <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                            Set port number for server listening, default to 5173
                        </div>
                        <a-input-number v-model:value="formData.port" :min="1" :max="65535" placeholder="Please enter a port number."
                            style="width: 100%" />
                    </div>
                </a-col>

                <!-- Supervisory authority Token -->
                <a-col :xs="24" :md="12">
                    <div style="margin-bottom: 8px;">
                        <div style="font-weight: 600; margin-bottom: 4px;">Supervisory authority Token</div>
                        <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                            For API The key for requesting the authorization, leaving blank does not enable the authorization
                        </div>
                        <a-input-password v-model:value="formData.authToken" placeholder="Please enter Token" type="password" />
                    </div>
                </a-col>

                <!-- Log Level -->
                <a-col :xs="24" :md="12">
                    <div style="margin-bottom: 8px;">
                        <div style="font-weight: 600; margin-bottom: 4px;">Log Level</div>
                        <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                            Set the level of detail of the server log output
                        </div>
                        <a-select v-model:value="formData.logLevel" style="width: 100%" placeholder="Please select the log level">
                            <a-select-option value="debug">Debug - Debug Log</a-select-option>
                            <a-select-option value="info">Info - General information</a-select-option>
                            <a-select-option value="warn">Warn - Warning Information</a-select-option>
                            <a-select-option value="error">Error - Errors only</a-select-option>
                        </a-select>
                    </div>
                </a-col>
            </a-row>

            <!-- Save button (bottom right corner)) -->
            <div style="display: flex; justify-content: flex-end; margin-top: 24px;">
                <a-button type="primary" @click="handleSave">
                    Save Settings
                </a-button>
            </div>
        </a-card>

    </a-layout>
</template>

<style scoped>
/* Make sure it's on the end of the phone. */
.ant-input-number {
    width: 100%;
}
</style>