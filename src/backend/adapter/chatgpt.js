/** Browser initialization metadata. Images use the ordinary explicit website send. */
export const manifest = {
    id: 'chatgpt',
    displayName: 'ChatGPT (image generation)',
    description: 'use ChatGPT The official network generates pictures to support the upload of reference pictures. ChatGPT Account, please use the membership account. (Organisation K12 Teacher certification), Non-member accounts will have speed limits..',

    // entry point URL
    getTargetUrl(config, workerConfig) {
        return 'https://chatgpt.com/';
    },

    // model list
    models: [
        { id: 'gpt-image-1.5', imagePolicy: 'optional' }
    ],

    // No navigation processor required
    navigationHandlers: [],

    controlsOnly: true
};
