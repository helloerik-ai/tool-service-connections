import type { ToolHandler } from './app.js';

export const exampleTextStats: ToolHandler = async argumentsValue => {
    if (Object.keys(argumentsValue).length !== 1 || typeof argumentsValue.text !== 'string'
        || argumentsValue.text.length > 1000) {
        throw new TypeError('Invalid example_text_stats arguments');
    }
    const text = argumentsValue.text;
    return {
        characterCount: [...text].length,
        wordCount: text.trim() ? text.trim().split(/\s+/u).length : 0,
    };
};
