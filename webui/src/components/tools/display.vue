<script setup>
import { ref, onMounted, onUnmounted } from 'vue';
import { useSettingsStore } from '@/stores/settings';
import {
    DesktopOutlined,
    DisconnectOutlined,
    ExpandOutlined,
    CompressOutlined,
    ReloadOutlined
} from '@ant-design/icons-vue';

const settingsStore = useSettingsStore();

// status
const loading = ref(true);
const vncStatus = ref(null);
const connectionState = ref('disconnected'); // disconnected, connecting, connected, error
const errorMessage = ref('');
const isFullscreen = ref(false);

// DOM References
const vncContainer = ref(null);

// noVNC instance
let rfb = null;
let RFB = null;

// get VNC status
async function fetchVncStatus() {
    try {
        const res = await fetch('/admin/vnc/status', {
            headers: settingsStore.getHeaders()
        });
        if (res.ok) {
            vncStatus.value = await res.json();
        }
    } catch (e) {
        console.error('get VNC Status Failed', e);
    } finally {
        loading.value = false;
    }
}

// connection VNC
async function connectVnc() {
    if (!vncStatus.value?.enabled) return;

    connectionState.value = 'connecting';
    errorMessage.value = '';

    try {
        // Dynamic Import noVNC
        if (!RFB) {
            const module = await import('@novnc/novnc/core/rfb.js');
            RFB = module.default;
        }

        // Build WebSocket URL
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/admin/vnc?token=${settingsStore.token}`;

        // Create RFB instance
        rfb = new RFB(vncContainer.value, wsUrl, {
            wsProtocols: ['binary']
        });

        // configuration
        rfb.scaleViewport = true;   // Scale remote images to fit containers
        rfb.clipViewport = false;   // No clippings
        rfb.resizeSession = false;   // Allows the remote session resolution to be adjusted

        // Listen to event
        rfb.addEventListener('connect', () => {
            connectionState.value = 'connected';
        });

        rfb.addEventListener('disconnect', (e) => {
            connectionState.value = 'disconnected';
            if (e.detail.clean === false) {
                errorMessage.value = 'Connection unexpectedly disconnected';
            }
            rfb = null;
        });

        rfb.addEventListener('credentialsrequired', () => {
            rfb.sendCredentials({ password: '' });
        });

    } catch (e) {
        connectionState.value = 'error';
        errorMessage.value = e.message || 'Connection failed';
    }
}

// Disconnect
function disconnectVnc() {
    if (rfb) {
        rfb.disconnect();
        rfb = null;
    }
    connectionState.value = 'disconnected';
}

// Toggle Full Screen
function toggleFullscreen() {
    if (!vncContainer.value) return;

    if (!document.fullscreenElement) {
        vncContainer.value.requestFullscreen();
        isFullscreen.value = true;
    } else {
        document.exitFullscreen();
        isFullscreen.value = false;
    }
}

// Listen to full screen changes
function handleFullscreenChange() {
    isFullscreen.value = !!document.fullscreenElement;
}

onMounted(async () => {
    await fetchVncStatus();
    document.addEventListener('fullscreenchange', handleFullscreenChange);
});

onUnmounted(() => {
    disconnectVnc();
    document.removeEventListener('fullscreenchange', handleFullscreenChange);
});
</script>

<template>
    <a-layout style="background: transparent;">
        <a-card title="Virtual monitor" :bordered="false" style="height: 100%">
            <!-- Loading -->
            <div v-if="loading" style="text-align: center; padding: 48px;">
                <a-spin size="large" />
                <div style="margin-top: 16px; color: #8c8c8c;">Checking VNC status...</div>
            </div>

            <!-- Not xvfbMode -->
            <div v-else-if="!vncStatus?.xvfbMode" style="text-align: center; padding: 48px;">
                <DisconnectOutlined style="font-size: 64px; color: #bfbfbf;" />
                <div style="margin-top: 16px; font-size: 16px; color: #595959;">Programs run without virtual monitors</div>
                <div style="margin-top: 8px; color: #8c8c8c;">
                    VNC Remote display only Linux Use in Environment <code>-xvfb -vnc</code> Available on parameter startup
                </div>
            </div>

            <!-- xvfbMode But... VNC Not enabled -->
            <div v-else-if="!vncStatus?.enabled" style="text-align: center; padding: 48px;">
                <DesktopOutlined style="font-size: 64px; color: #bfbfbf;" />
                <div style="margin-top: 16px; font-size: 16px; color: #595959;">VNC Service not started</div>
                <div style="margin-top: 8px; color: #8c8c8c;">
                    Make sure you include it on startup <code>-vnc</code> Parameters, installed x11vnc
                </div>
            </div>

            <!-- VNC Available -->
            <div v-else>
                <!-- Control Bar -->
                <div style="margin-bottom: 16px; display: flex; justify-content: space-between; align-items: center;">
                    <div>
                        <a-tag v-if="connectionState === 'connected'" color="success">connected</a-tag>
                        <a-tag v-else-if="connectionState === 'connecting'" color="processing">connecting...</a-tag>
                        <a-tag v-else-if="connectionState === 'error'" color="error">Connection error</a-tag>
                        <a-tag v-else color="default">Not connected</a-tag>
                        <span v-if="errorMessage" style="margin-left: 8px; color: #ff4d4f; font-size: 12px;">
                            {{ errorMessage }}
                        </span>
                    </div>
                    <a-space>
                        <a-button v-if="connectionState !== 'connected'" type="primary" @click="connectVnc"
                            :loading="connectionState === 'connecting'">
                            <template #icon>
                                <DesktopOutlined />
                            </template>
                            connection
                        </a-button>
                        <a-button v-else danger @click="disconnectVnc">
                            <template #icon>
                                <DisconnectOutlined />
                            </template>
                            Disconnect
                        </a-button>
                        <a-button @click="toggleFullscreen" :disabled="connectionState !== 'connected'">
                            <template #icon>
                                <CompressOutlined v-if="isFullscreen" />
                                <ExpandOutlined v-else />
                            </template>
                        </a-button>
                        <a-button @click="fetchVncStatus">
                            <template #icon>
                                <ReloadOutlined />
                            </template>
                        </a-button>
                    </a-space>
                </div>

                <!-- VNC Show Area -->
                <div ref="vncContainer"
                    style="width: 100%; aspect-ratio: 16/9; min-height: 400px; max-height: 70vh; background: #000; border-radius: 8px; overflow: hidden;">
                    <div v-if="connectionState === 'disconnected'"
                        style="height: 100%; display: flex; align-items: center; justify-content: center; color: #595959;">
                        <div style="text-align: center;">
                            <DesktopOutlined style="font-size: 48px; color: #434343;" />
                            <div style="margin-top: 16px;">Click"connection"Button to View Remote Monitor</div>
                        </div>
                    </div>
                </div>

                <!-- Information -->
                <div style="margin-top: 12px; font-size: 12px; color: #8c8c8c;">
                    Monitor: {{ vncStatus.display }} | VNC port: {{ vncStatus.port }}
                </div>
            </div>
        </a-card>
    </a-layout>
</template>
