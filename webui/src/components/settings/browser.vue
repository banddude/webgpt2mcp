<script setup>
import { onMounted, reactive } from 'vue';
import { useSettingsStore } from '@/stores/settings';

const settingsStore = useSettingsStore();

// Form data
const formData = reactive({
    path: '',
    headless: false,
    fission: true,
    humanizeCursor: false, // false | true | 'camou'
    // CSS Performance optimization
    cssAnimation: false,
    cssFilter: false,
    cssFont: false,
    // Global Agent
    proxyEnable: false,
    proxyType: 'http',
    proxyHost: '127.0.0.1',
    proxyPort: 7890,
    proxyAuth: false,
    proxyUser: '',
    proxyPasswd: ''
});

onMounted(async () => {
    await settingsStore.fetchBrowserConfig();
    const cfg = settingsStore.browserConfig || {};
    formData.path = cfg.path || '';
    formData.headless = cfg.headless || false;
    formData.fission = cfg.fission!== false; // default true
    // humanizeCursor: false=Disable, true=ghost-cursor, 'camou'=Camoufox Internal
    formData.humanizeCursor = cfg.humanizeCursor ?? false;

    // CSS Performance optimization
    if (cfg.cssInject) {
        formData.cssAnimation = cfg.cssInject.animation || false;
        formData.cssFilter = cfg.cssInject.filter || false;
        formData.cssFont = cfg.cssInject.font || false;
    }

    if (cfg.proxy) {
        formData.proxyEnable = cfg.proxy.enable || false;
        formData.proxyType = cfg.proxy.type || 'http';
        formData.proxyHost = cfg.proxy.host || '';
        formData.proxyPort = cfg.proxy.port || 7890;
        formData.proxyAuth = cfg.proxy.auth || false;
        formData.proxyUser = cfg.proxy.username || '';
        formData.proxyPasswd = cfg.proxy.password || '';
    }
});

// Save Settings
const handleSave = async () => {
    const config = {
        path: formData.path,
        headless: formData.headless,
        cssInject: {
            animation: formData.cssAnimation,
            filter: formData.cssFilter,
            font: formData.cssFont
        },
        fission: formData.fission,
        humanizeCursor: formData.humanizeCursor,
        proxy: {
            enable: formData.proxyEnable,
            type: formData.proxyType,
            host: formData.proxyHost,
            port: formData.proxyPort,
            auth: formData.proxyAuth,
            username: formData.proxyUser,
            password: formData.proxyPasswd
        }
    };
    await settingsStore.saveBrowserConfig(config);
};
</script>

<template>
    <a-layout style="background: transparent;">
        <a-card title="Browser Settings" :bordered="false" style="width: 100%;">
            <a-row :gutter="[16, 16]">
                <!-- Browser Executable File Path -->
                <a-col :xs="24" :md="24">
                    <div style="margin-bottom: 8px;">
                        <div style="font-weight: 600; margin-bottom: 4px;">Browser Executable File Path</div>
                        <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                            Use empty Camoufox Default Download Path<br>
                            Windows Example:: C:\camoufox\camoufox.exe<br>
                            Linux Example:: /opt/camoufox/camoufox
                        </div>
                        <a-input v-model:value="formData.path" placeholder="Use default path to leave empty" />
                    </div>
                </a-col>

                <!-- Headless Mode -->
                <a-col :xs="24" :md="12">
                    <div style="margin-bottom: 8px;">
                        <div style="font-weight: 600; margin-bottom: 4px;">Headless Mode</div>
                        <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                            Run without an interface on the enabled browser<br>
                            Login Mode and Xvfb Mode will ignore the settings and force the headless mode to be disabled.
                        </div>
                        <a-switch v-model:checked="formData.headless" />
                        <span style="margin-left: 8px;">
                            {{ formData.headless? 'enabled': 'Not enabled' }}
                        </span>
                    </div>
                </a-col>

                <!-- Site quarantine. (Fission) -->
                <a-col :xs="24" :md="12">
                    <div style="margin-bottom: 8px;">
                        <div style="font-weight: 600; margin-bottom: 4px;">Site quarantine. (fission.autostart)</div>
                        <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                            Closeable low memory occupancy, suitable for low fit servers<br>
                            Normal FireFox The user is default-opened, please close as appropriate<br>
                            <span style="color: #faad14;">⚠️ Anti-climbing detection may identify automated features through a single test process or delays across processes</span>
                        </div>
                        <a-switch v-model:checked="formData.fission" />
                        <span style="margin-left: 8px;">
                            {{ formData.fission? 'enabled': 'Closed (Save Memory)' }}
                        </span>
                    </div>
                </a-col>

                <!-- Mouse trail -->
                <a-col :xs="24" :md="24">
                    <div style="margin-bottom: 8px;">
                        <div style="font-weight: 600; margin-bottom: 4px;">Mouse trail mode</div>
                        <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 8px;">
                            Control the extent to which mouse clicks are humanized, affecting performance and the risk of anti-crawling
                        </div>
                        <a-segmented v-model:value="formData.humanizeCursor" block :options="[
                            { label: 'Disabled (fastest)', value: false },
                            { label: 'Ghost-Cursor (more human-like)', value: true },
                            { label: 'Camoufox Internal (Balance)', value: 'camou' }
                        ]" />
                        <div style="font-size: 11px; color: #8c8c8c; margin-top: 6px;">
                            <span v-if="formData.humanizeCursor === false">use Playwright Native clicks, best performance, but could be tested for automation.</span>
                            <span v-else-if="formData.humanizeCursor === true">Use project optimization ghost-cursor
                                Simulates human mouse tracks (if no positive clicks) with slightly less performance</span>
                            <span v-else>use Camoufox Embedded humanize Function, performance and humanized balance choices</span>
                        </div>
                    </div>
                </a-col>
            </a-row>

            <!-- Global proxy settings (folding panel)) -->
            <div style="margin-top: 16px;">
                <a-collapse>
                    <a-collapse-panel key="proxy" header="Global Proxy Settings">
                        <div style="font-size: 12px; color: #8c8c8c; margin-bottom: 16px;">
                            If the instance does not have an independent configuration agent, this global proxy will be used
                        </div>

                        <!-- Whether to Enable Proxy -->
                        <div style="margin-bottom: 16px;">
                            <a-switch v-model:checked="formData.proxyEnable" />
                            <span style="margin-left: 8px;">
                                {{ formData.proxyEnable? 'Global Agent enabled': 'No global agent enabled' }}
                            </span>
                        </div>

                        <!-- Proxy Type -->
                        <div style="margin-bottom: 16px;" v-if="formData.proxyEnable">
                            <div style="font-weight: 600; margin-bottom: 8px;">Proxy Type</div>
                            <a-segmented v-model:value="formData.proxyType" block :options="[
                                { label: 'HTTP', value: 'http' },
                                { label: 'SOCKS5', value: 'socks5' }
                            ]" />
                        </div>

                        <a-row :gutter="16" v-if="formData.proxyEnable">
                            <!-- Proxy Host -->
                            <a-col :xs="24" :md="12">
                                <div style="margin-bottom: 16px;">
                                    <div style="font-weight: 600; margin-bottom: 8px;">Proxy Host</div>
                                    <a-input v-model:value="formData.proxyHost" placeholder="e.g.: 127.0.0.1" />
                                </div>
                            </a-col>

                            <!-- Proxy Port -->
                            <a-col :xs="24" :md="12">
                                <div style="margin-bottom: 16px;">
                                    <div style="font-weight: 600; margin-bottom: 8px;">Proxy Port</div>
                                    <a-input-number v-model:value="formData.proxyPort" :min="1" :max="65535"
                                        style="width: 100%" placeholder="e.g.: 7890" />
                                </div>
                            </a-col>
                        </a-row>

                        <!-- Whether authentication is required -->
                        <div style="margin-bottom: 16px;" v-if="formData.proxyEnable">
                            <div style="font-weight: 600; margin-bottom: 8px;">Proxy Authentication</div>
                            <a-switch v-model:checked="formData.proxyAuth" />
                            <span style="margin-left: 8px;">
                                {{ formData.proxyAuth? 'Authentication required': 'No authentication required' }}
                            </span>
                        </div>

                        <a-row :gutter="16" v-if="formData.proxyEnable && formData.proxyAuth">
                            <!-- Username -->
                            <a-col :xs="24" :md="12">
                                <div style="margin-bottom: 16px;">
                                    <div style="font-weight: 600; margin-bottom: 8px;">Username</div>
                                    <a-input v-model:value="formData.proxyUser" placeholder="Please enter a username" />
                                </div>
                            </a-col>

                            <!-- Password -->
                            <a-col :xs="24" :md="12">
                                <div style="margin-bottom: 16px;">
                                    <div style="font-weight: 600; margin-bottom: 8px;">Password</div>
                                    <a-input-password v-model:value="formData.proxyPasswd" placeholder="Please enter the password." />
                                </div>
                            </a-col>
                        </a-row>
                    </a-collapse-panel>

                    <!-- CSS Performance optimization -->
                    <a-collapse-panel key="cssInject" header="CSS Optimised infusion of performance">
                        <a-alert message="⚡ Applicable to None GPU Could not close temporary folder:%s CPU Pressure" type="info" show-icon
                            style="margin-bottom: 16px;" />

                        <!-- Disable Animation -->
                        <div style="margin-bottom: 16px; padding: 12px; background: #fafafa; border-radius: 6px;">
                            <div style="display: flex; align-items: center; justify-content: space-between;">
                                <div>
                                    <div style="font-weight: 600; margin-bottom: 4px;">Disable Web Animation</div>
                                    <div style="font-size: 12px; color: #8c8c8c;">
                                        Remove transition and animation, Significant decrease CPU Ongoing occupation
                                    </div>
                                    <a-tag color="green" style="margin-top: 6px;">Risk: low</a-tag>
                                    <span style="font-size: 11px; color: #389e0d; margin-left: 8px;">
                                        Almost without prejudice to browser fingerprints, but could cause some of the page layouts to be abnormal.
                                    </span>
                                </div>
                                <a-switch v-model:checked="formData.cssAnimation" />
                            </div>
                        </div>

                        <!-- Disable Filter -->
                        <div style="margin-bottom: 16px; padding: 12px; background: #fafafa; border-radius: 6px;">
                            <div style="display: flex; align-items: center; justify-content: space-between;">
                                <div>
                                    <div style="font-weight: 600; margin-bottom: 4px;">Disable Filters and Shadows</div>
                                    <div style="font-size: 12px; color: #8c8c8c;">
                                        Remove blur(Blur), box-shadow(Shadow) Waiting for complicated rendering.
                                    </div>
                                    <a-tag color="orange" style="margin-top: 6px;">Risk: Medium</a-tag>
                                    <span style="font-size: 11px; color: #faad14; margin-left: 8px;">
                                        The interface becomes ugly, and a few back-crawlings are likely to test the style calculations.
                                    </span>
                                </div>
                                <a-switch v-model:checked="formData.cssFilter" />
                            </div>
                        </div>

                        <!-- Lower font rendering -->
                        <div style="padding: 12px; background: #fff2f0; border-radius: 6px; border: 1px solid #ffccc7;">
                            <div style="display: flex; align-items: center; justify-content: space-between;">
                                <div>
                                    <div style="font-weight: 600; margin-bottom: 4px;">Lower Font Rendering</div>
                                    <div style="font-size: 12px; color: #8c8c8c;">
                                        Force a hypersonic rendering mode with a slight reduction CPU Drawing Pressure
                                    </div>
                                    <a-tag color="red" style="margin-top: 6px;">⚠️ Risk: High</a-tag>
                                    <div style="font-size: 11px; color: #cf1322; margin-top: 4px;">
                                        It leads to serries on the edges of text and may result in font fingerprints that are not in line with standard browsers and are easily re-crawled to higher levels.
                                    </div>
                                </div>
                                <a-switch v-model:checked="formData.cssFont" />
                            </div>
                        </div>
                    </a-collapse-panel>
                </a-collapse>
            </div>

            <!-- Save button (bottom right corner)) -->
            <div style="display: flex; justify-content: flex-end; margin-top: 24px;">
                <a-button type="primary" @click="handleSave">
                    Save Settings
                </a-button>
            </div>
        </a-card>
    </a-layout>
</template>
