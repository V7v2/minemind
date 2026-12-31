/**
 * Multi-provider LLM adapter with budget-aware auto model selection.
 * Supports: Gemini, OpenAI, Anthropic Claude, OpenRouter, AI Router, and Custom OpenAI-compatible endpoints.
 */

const PROVIDER_DEFAULTS = {
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    tiers: {
      low: 'gemini-2.5-flash',
      mid: 'gemini-2.5-flash',
      high: 'gemini-2.5-pro',
    },
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    tiers: {
      low: 'gpt-4o-mini',
      mid: 'gpt-4o',
      high: 'gpt-5',
    },
  },
  claude: {
    label: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com/v1',
    tiers: {
      low: 'claude-3-5-haiku-latest',
      mid: 'claude-sonnet-4-20250514',
      high: 'claude-opus-4-20250514',
    },
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    tiers: {
      low: 'google/gemini-2.5-flash',
      mid: 'openai/gpt-4o-mini',
      high: 'anthropic/claude-sonnet-4',
    },
  },
  airouter: {
    label: 'AI Router',
    baseUrl: 'https://api.airouter.in/v1',
    tiers: {
      low: 'openai/gpt-5-nano',
      mid: 'openai/gpt-5-nano',
      high: 'anthropic/claude-opus-5',
    },
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    baseUrl: 'http://localhost:11434/v1',
    tiers: {
      low: 'llama3.2',
      mid: 'llama3.2',
      high: 'llama3.2',
    },
  },
};

function selectModel(provider, requestedModel, budgetUsd = 5) {
  if (requestedModel && requestedModel !== 'auto') return requestedModel;
  const preset = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.custom;
  const budget = Number(budgetUsd) || 0;
  if (budget <= 5) return preset.tiers.low;
  if (budget <= 20) return preset.tiers.mid;
  return preset.tiers.high;
}

function cleanJson(text) {
  return String(text || '')
    .replace(/^```json\s*|\s*```$/g, '')
    .trim();
}

async function callLLM({ provider, apiKey, baseUrl, model, budgetUsd, prompt }) {
  const preset = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.custom;
  const resolvedModel = selectModel(provider, model, budgetUsd);
  const urlBase = (baseUrl || preset.baseUrl).replace(/\/$/, '');

  if (provider === 'gemini') {
    const url = `${urlBase}/models/${resolvedModel}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
      }),
    });
    if (!res.ok) throw new Error(`Gemini API ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Empty response from Gemini');
    return { model: resolvedModel, parsed: JSON.parse(cleanJson(text)) };
  }

  if (provider === 'claude') {
    const res = await fetch(`${urlBase}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: resolvedModel,
        max_tokens: 512,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`Claude API ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const text = data.content?.[0]?.text;
    if (!text) throw new Error('Empty response from Claude');
    return { model: resolvedModel, parsed: JSON.parse(cleanJson(text)) };
  }

  // OpenAI, OpenRouter, AI Router, Custom OpenAI-compatible
  const res = await fetch(`${urlBase}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: resolvedModel,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) throw new Error(`${preset.label} API ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error(`Empty response from ${preset.label}`);
  return { model: resolvedModel, parsed: JSON.parse(cleanJson(text)) };
}

module.exports = { PROVIDER_DEFAULTS, selectModel, callLLM };
