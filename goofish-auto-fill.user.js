// ==UserScript==
// @name         闲鱼自动铺货助手
// @namespace    https://www.goofish.com/
// @version      5.0.0
// @description  闲鱼网页端发布商品自动填充 - AI智能生成商品数据+图片/宝贝描述/属性规格/商品规格/价格
// @author       AutoFill
// @match        https://www.goofish.com/publish*
// @match        https://www.goofish.com/edit/*
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const PANEL_ID = 'gf-autofill-panel';

  const CONFIG = {
    FILL_DELAY: 600,
    PAGE_LOAD_WAIT: 3000,
  };

  let autoSelectCategory = GM_getValue('autoSelectCategory', false);

  const DEFAULT_SYSTEM_PROMPT = `你是一个闲鱼商品数据生成专家。用户会描述想要发布的商品,你需要生成符合以下JSON结构的商品数据。
必须返回一个JSON数组,每个元素包含:
- title: 商品标题(吸引眼球,包含关键词,50字以内)
- images: 空数组 []
- imagePrompts: 数组,包含2-3个用于AI生图的详细提示词(中文,描述电商封面图风格,包含尺寸1200x1200)
- description: 商品描述(使用emoji和排版,突出卖点,包含服务流程和售后保障)
- attributes: 对象,商品属性(如品牌、成色等,可为空对象{})
- specs: 数组,商品规格,每个规格包含name和values数组,values中每项包含value/price/stock。name优先使用平台预设类型:尺码/容量/份数/大小/高度/总量,不匹配时可用自定义名称
- price: 最低价格(数字)
- stock: 库存数量(数字,通常999)

只返回JSON,不要任何解释文字。`;

  const AI_CONFIG = {
    text: {
      apiUrl: GM_getValue('ai_text_apiUrl', 'https://api.deepseek.com/v1/chat/completions'),
      model: GM_getValue('ai_text_model', 'deepseek-chat'),
      apiKey: GM_getValue('ai_text_apiKey', ''),
      systemPrompt: GM_getValue('ai_text_systemPrompt', DEFAULT_SYSTEM_PROMPT),
    },
    image: {
      apiUrl: GM_getValue('ai_image_apiUrl', 'https://api.openai.com/v1/images/generations'),
      model: GM_getValue('ai_image_model', 'gpt-image-2'),
      apiKey: GM_getValue('ai_image_apiKey', ''),
    },
  };

  function saveAIConfig() {
    GM_setValue('ai_text_apiUrl', AI_CONFIG.text.apiUrl);
    GM_setValue('ai_text_model', AI_CONFIG.text.model);
    GM_setValue('ai_text_apiKey', AI_CONFIG.text.apiKey);
    GM_setValue('ai_text_systemPrompt', AI_CONFIG.text.systemPrompt);
    GM_setValue('ai_image_apiUrl', AI_CONFIG.image.apiUrl);
    GM_setValue('ai_image_model', AI_CONFIG.image.model);
    GM_setValue('ai_image_apiKey', AI_CONFIG.image.apiKey);
  }

  function gmFetch(url, options = {}) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: options.method || 'GET',
        url,
        headers: options.headers || {},
        data: options.body || null,
        responseType: options.responseType || 'text',
        onload: (resp) => {
          if (resp.status >= 200 && resp.status < 300) {
            resolve(resp);
          } else {
            reject(new Error(`HTTP ${resp.status}: ${resp.responseText?.substring(0, 200)}`));
          }
        },
        onerror: (err) => reject(new Error('Network error: ' + JSON.stringify(err))),
        ontimeout: () => reject(new Error('Request timeout')),
      });
    });
  }

  async function callTextAI(userPrompt) {
    if (!AI_CONFIG.text.apiKey) throw new Error('请先配置文本AI的API Key');

    const systemPrompt = AI_CONFIG.text.systemPrompt || DEFAULT_SYSTEM_PROMPT;

    const resp = await gmFetch(AI_CONFIG.text.apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${AI_CONFIG.text.apiKey}`,
      },
      body: JSON.stringify({
        model: AI_CONFIG.text.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.7,
      }),
    });

    const data = JSON.parse(resp.responseText);
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error('AI返回内容为空');

    const jsonMatch = content.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
      const objMatch = content.match(/\{[\s\S]*\}/);
      if (objMatch) return [JSON.parse(objMatch[0])];
      throw new Error('无法从AI响应中解析JSON');
    }
    return JSON.parse(jsonMatch[0]);
  }

  async function generateImageFromPrompt(prompt) {
    if (!AI_CONFIG.image.apiKey) throw new Error('请先配置图片AI的API Key');

    const resp = await gmFetch(AI_CONFIG.image.apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${AI_CONFIG.image.apiKey}`,
      },
      body: JSON.stringify({
        model: AI_CONFIG.image.model,
        prompt: prompt,
        n: 1,
        size: '1024x1024',
        quality: 'medium',
        output_format: 'png',
      }),
    });

    const data = JSON.parse(resp.responseText);
    if (data.data?.[0]?.b64_json) return `data:image/png;base64,${data.data[0].b64_json}`;
    if (data.data?.[0]?.url) return data.data[0].url;
    throw new Error('图片生成返回格式异常: ' + JSON.stringify(data).substring(0, 200));
  }

  async function downloadImageAsFile(url, filename) {
    if (url.startsWith('data:')) {
      const parts = url.split(',');
      const mime = parts[0].match(/:(.*?);/)[1];
      const bstr = atob(parts[1]);
      const arr = new Uint8Array(bstr.length);
      for (let i = 0; i < bstr.length; i++) arr[i] = bstr.charCodeAt(i);
      return new File([arr], filename, { type: mime });
    }
    const resp = await gmFetch(url, { responseType: 'blob' });
    const blob = resp.response;
    return new File([blob], filename, { type: blob.type || 'image/png' });
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function stripEmoji(text) {
    if (!text) return text;
    return text.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{200D}\u{20E3}\u{E0020}-\u{E007F}\u{FE0F}\u{2300}-\u{23FF}\u{2B50}\u{2B55}\u{2934}\u{2935}\u{25AA}-\u{25FE}\u{2600}-\u{26FF}\u{2702}-\u{27B0}\u{3030}\u{303D}\u{3297}\u{3299}\u{200B}\u{200D}\u{20E3}\u{FE0F}]/gu, '');
  }

  // ==================== 排除自身面板的查询 ====================
  function isOurElement(el) {
    return el && el.closest && el.closest('#' + PANEL_ID);
  }

  function $$(selector) {
    return [...document.querySelectorAll(selector)].filter(el => !isOurElement(el));
  }

  // ==================== React 兼容输入 ====================
  function triggerReactChange(el, value) {
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'value'
    )?.set;
    const nativeTextAreaValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype, 'value'
    )?.set;

    const setter = el.tagName === 'TEXTAREA' ? nativeTextAreaValueSetter : nativeInputValueSetter;
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }

    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));

    const reactKey = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$') || k.startsWith('__reactProps$'));
    if (reactKey && reactKey.startsWith('__reactProps$')) {
      const props = el[reactKey];
      if (props && props.onChange) {
        props.onChange({ target: el, currentTarget: el });
      }
    }
  }

  function simulateInput(el, value) {
    el.focus();
    el.dispatchEvent(new Event('focus', { bubbles: true }));
    triggerReactChange(el, value);
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  function simulateClick(el) {
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }

  function simulateTyping(el, value) {
    el.focus();
    el.dispatchEvent(new Event('focus', { bubbles: true }));

    const nativeSetter = el.tagName === 'TEXTAREA'
      ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    if (nativeSetter) nativeSetter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));

    for (let i = 0; i < value.length; i++) {
      const char = value[i];
      el.dispatchEvent(new KeyboardEvent('keydown', { key: char, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keypress', { key: char, bubbles: true }));

      const current = el.value + char;
      if (nativeSetter) nativeSetter.call(el, current);
      el.dispatchEvent(new InputEvent('input', { data: char, inputType: 'insertText', bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: char, bubbles: true }));
    }

    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  // ==================== 元素查找 ====================
  function findByPlaceholder(keyword) {
    return $$(('input, textarea')).find(el => el.placeholder && el.placeholder.includes(keyword)) || null;
  }

  function findElementByText(selector, text) {
    return $$(selector).find(el => el.textContent.trim().includes(text)) || null;
  }

  function findNearbyInput(labelText) {
    const allEls = $$('span, div, label, p, td, th');
    for (const el of allEls) {
      const t = el.textContent.trim();
      if (t === labelText || (t.includes(labelText) && t.length < labelText.length + 10)) {
        let parent = el.parentElement;
        for (let i = 0; i < 5 && parent; i++) {
          if (isOurElement(parent)) break;
          const input = [...parent.querySelectorAll('input, textarea, [contenteditable="true"]')]
            .find(inp => !isOurElement(inp));
          if (input) return input;
          parent = parent.parentElement;
        }
      }
    }
    return null;
  }

  // ==================== 诊断：扫描页面所有表单元素并导出文件 ====================
  function diagnosePage() {
    const lines = [];
    const d = (msg) => { lines.push(msg); log(msg); };

    d(`========== 闲鱼铺货助手 页面诊断 ==========`);
    d(`URL: ${location.href}`);
    d(`时间: ${new Date().toLocaleString()}`);
    d(`UA: ${navigator.userAgent}`);
    d('');

    const inputs = $$('input');
    const textareas = $$('textarea');
    const editables = $$('[contenteditable="true"]');

    d(`[统计] input: ${inputs.length}, textarea: ${textareas.length}, contenteditable: ${editables.length}`);
    d('');

    d('=== INPUT 元素 ===');
    inputs.forEach((el, i) => {
      const rect = el.getBoundingClientRect();
      const visible = rect.width > 0 && rect.height > 0;
      const info = [
        `type=${el.type || 'text'}`,
        el.placeholder ? `placeholder="${el.placeholder}"` : '',
        el.name ? `name="${el.name}"` : '',
        el.id ? `id="${el.id}"` : '',
        `class="${(el.className || '').substring(0, 80)}"`,
        el.value ? `value="${el.value.substring(0, 50)}"` : '',
        `visible=${visible}`,
        `size=${Math.round(rect.width)}x${Math.round(rect.height)}`,
        `disabled=${el.disabled}`,
        `readonly=${el.readOnly}`,
      ].filter(Boolean).join(', ');
      d(`  input[${i}]: ${info}`);

      let parent = el.parentElement;
      const ancestors = [];
      for (let j = 0; j < 3 && parent; j++) {
        ancestors.push(`<${parent.tagName.toLowerCase()} class="${(parent.className || '').substring(0, 50)}">`);
        parent = parent.parentElement;
      }
      d(`    ancestors: ${ancestors.join(' > ')}`);

      const nearbyText = getNearbyText(el);
      if (nearbyText) d(`    nearbyText: "${nearbyText}"`);
    });
    d('');

    d('=== TEXTAREA 元素 ===');
    textareas.forEach((el, i) => {
      const rect = el.getBoundingClientRect();
      const visible = rect.width > 0 && rect.height > 0;
      const info = [
        el.placeholder ? `placeholder="${el.placeholder}"` : '',
        el.name ? `name="${el.name}"` : '',
        el.id ? `id="${el.id}"` : '',
        `class="${(el.className || '').substring(0, 80)}"`,
        el.value ? `value="${el.value.substring(0, 50)}"` : '',
        `visible=${visible}`,
        `size=${Math.round(rect.width)}x${Math.round(rect.height)}`,
      ].filter(Boolean).join(', ');
      d(`  textarea[${i}]: ${info}`);

      const nearbyText = getNearbyText(el);
      if (nearbyText) d(`    nearbyText: "${nearbyText}"`);
    });
    d('');

    d('=== CONTENTEDITABLE 元素 ===');
    editables.forEach((el, i) => {
      const rect = el.getBoundingClientRect();
      const visible = rect.width > 0 && rect.height > 0;
      const info = [
        `tag=${el.tagName}`,
        `class="${(el.className || '').substring(0, 80)}"`,
        el.textContent ? `text="${el.textContent.substring(0, 50)}"` : 'text=""',
        `visible=${visible}`,
        `size=${Math.round(rect.width)}x${Math.round(rect.height)}`,
      ].filter(Boolean).join(', ');
      d(`  editable[${i}]: ${info}`);

      const nearbyText = getNearbyText(el);
      if (nearbyText) d(`    nearbyText: "${nearbyText}"`);
    });
    d('');

    d('=== 页面文本标签 (含"描述/价格/规格/属性/品牌/成色") ===');
    const keywords = ['描述', '价格', '规格', '属性', '品牌', '成色', '运费', '标题', '库存'];
    const allText = $$('span, div, label, p, td, th, h1, h2, h3, h4, h5');
    const matched = [];
    allText.forEach(el => {
      const t = el.textContent.trim();
      if (t.length > 0 && t.length < 20 && keywords.some(k => t.includes(k))) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          matched.push({
            text: t,
            tag: el.tagName,
            className: (el.className || '').substring(0, 60),
          });
        }
      }
    });
    const unique = [...new Map(matched.map(m => [m.text + m.className, m])).values()];
    unique.forEach((m, i) => {
      d(`  [${i}] "${m.text}" <${m.tag.toLowerCase()} class="${m.className}">`);
    });
    d('');

    d('=== 所有可见 BUTTON / role=button ===');
    const buttons = $$('button, [role="button"]').filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    buttons.slice(0, 30).forEach((el, i) => {
      d(`  btn[${i}]: "${el.textContent.trim().substring(0, 30)}" <${el.tagName.toLowerCase()} class="${(el.className || '').substring(0, 50)}">`);
    });
    d('');

    d('========== 诊断结束 ==========');

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `goofish-diagnose-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);

    showNotification('诊断文件已下载', 'success');
  }

  function getNearbyText(el) {
    let parent = el.parentElement;
    for (let i = 0; i < 3 && parent; i++) {
      if (isOurElement(parent)) return '';
      const spans = parent.querySelectorAll('span, label, p, div');
      for (const s of spans) {
        const t = s.textContent.trim();
        if (t.length > 0 && t.length < 20 && s !== el && !s.contains(el)) {
          return t;
        }
      }
      parent = parent.parentElement;
    }
    return '';
  }

  // ==================== Ant Design 表单辅助 ====================
  function findAntFormItem(labelText) {
    const labels = $$('label, .ant-col.ant-form-item-label');
    for (const lbl of labels) {
      const t = lbl.textContent.trim().replace(/[*：:\s]/g, '');
      if (t === labelText || t.includes(labelText)) {
        const formItem = lbl.closest('.ant-form-item') || lbl.closest('.ant-row');
        if (formItem) return formItem;
      }
    }
    return null;
  }

  async function fillAntSelect(formItem, value) {
    const selector = formItem.querySelector('.ant-select-selector');
    if (!selector) return false;

    const isAuto = value === 'auto';

    simulateClick(selector);
    await sleep(400);

    const dropdowns = [...document.querySelectorAll('.ant-select-dropdown')].filter(d => {
      const r = d.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });

    for (const dropdown of dropdowns) {
      const options = dropdown.querySelectorAll('.ant-select-item-option');
      if (isAuto && options.length > 0) {
        simulateClick(options[0]);
        await sleep(200);
        return true;
      }
      for (const opt of options) {
        const optText = opt.textContent.trim();
        if (optText === value || optText.includes(value) || value.includes(optText)) {
          simulateClick(opt);
          await sleep(200);
          return true;
        }
      }
    }

    const searchInput = formItem.querySelector('.ant-select-selection-search-input');
    if (searchInput && !isAuto) {
      simulateInput(searchInput, value);
      await sleep(500);
      const dropdowns2 = [...document.querySelectorAll('.ant-select-dropdown')].filter(d => {
        const r = d.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      for (const dropdown of dropdowns2) {
        const options = dropdown.querySelectorAll('.ant-select-item-option');
        if (options.length > 0) {
          simulateClick(options[0]);
          await sleep(200);
          return true;
        }
      }
    }

    document.body.click();
    await sleep(100);
    return false;
  }

  async function fillAntInput(formItem, value) {
    const input = formItem.querySelector('input.ant-input, textarea.ant-input, input');
    if (!input) return false;
    simulateInput(input, String(value));
    await sleep(100);
    if (input.value !== String(value)) simulateTyping(input, String(value));
    return true;
  }

  // ==================== 填充: 标题 ====================
  async function fillTitle(title) {
    if (!title) return false;
    title = stripEmoji(title);
    log('填充标题...');

    const titleFormItem = findAntFormItem('标题');
    if (titleFormItem) {
      const input = titleFormItem.querySelector('input.ant-input, textarea.ant-input, input, textarea');
      if (input) {
        simulateInput(input, title);
        await sleep(100);
        if (input.value !== title) simulateTyping(input, title);
        log('标题填充成功 (通过label)');
        return true;
      }
    }

    const byPlaceholder = findByPlaceholder('标题') || findByPlaceholder('宝贝名称') || findByPlaceholder('请输入');
    if (byPlaceholder) {
      simulateInput(byPlaceholder, title);
      await sleep(100);
      if (byPlaceholder.value !== title) simulateTyping(byPlaceholder, title);
      log('标题填充成功 (通过placeholder)');
      return true;
    }

    const titleInput = findNearbyInput('标题');
    if (titleInput) {
      simulateInput(titleInput, title);
      await sleep(100);
      if (titleInput.value !== title) simulateTyping(titleInput, title);
      log('标题填充成功 (通过近似匹配)');
      return true;
    }

    log('未找到标题输入框（闲鱼可能由描述自动生成标题）', 'warn');
    return false;
  }

  // ==================== 填充: 宝贝描述 (contenteditable div) ====================
  async function fillDescription(desc) {
    if (!desc) return false;
    desc = stripEmoji(desc);
    log('填充宝贝描述...');

    const editable =
      $$('[class*="editor--"][contenteditable="true"]')[0] ||
      $$('[contenteditable="true"]')[0];

    if (editable) {
      log(`  找到编辑器: class="${(editable.className || '').substring(0, 50)}"`);
      editable.focus();
      await sleep(100);
      editable.innerHTML = '';
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, desc);
      editable.dispatchEvent(new Event('input', { bubbles: true }));
      editable.dispatchEvent(new Event('change', { bubbles: true }));
      editable.dispatchEvent(new Event('blur', { bubbles: true }));

      await sleep(200);
      editable.focus();
      editable.dispatchEvent(new Event('blur', { bubbles: true }));

      log('宝贝描述填充成功');
      return true;
    }

    const textarea = $$('textarea')[0];
    if (textarea) {
      simulateInput(textarea, desc);
      log('宝贝描述填充成功 (textarea)');
      return true;
    }

    log('未找到宝贝描述编辑器', 'error');
    return false;
  }

  // ==================== 填充: 图片 (本地文件选择器) ====================
  function findUploadFileInput() {
    const uploadWrappers = $$('.ant-upload-wrapper');
    for (const wrapper of uploadWrappers) {
      const selectDiv = wrapper.querySelector('.ant-upload.ant-upload-select');
      if (selectDiv && selectDiv.getBoundingClientRect().width > 0) {
        const input = selectDiv.querySelector('input[type="file"]');
        if (input) return input;
      }
    }
    const selectDiv = $$('.ant-upload.ant-upload-select').find(el =>
      el.getBoundingClientRect().width > 0
    );
    return selectDiv ? selectDiv.querySelector('input[type="file"]') : null;
  }

  function pickLocalFiles(expectedCount) {
    return new Promise((resolve) => {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.multiple = true;
      picker.accept = 'image/*';
      picker.style.display = 'none';
      document.body.appendChild(picker);

      let resolved = false;
      const done = (files) => {
        if (resolved) return;
        resolved = true;
        picker.remove();
        resolve(files);
      };

      picker.addEventListener('change', () => done([...picker.files]));

      window.addEventListener('focus', function onFocus() {
        setTimeout(() => {
          window.removeEventListener('focus', onFocus);
          if (!resolved && picker.files.length === 0) done([]);
        }, 1000);
      }, { once: true });

      showNotification(`请选择商品图片（期望 ${expectedCount} 张）`, 'info');
      log(`弹出文件选择器，期望 ${expectedCount} 张图片...`);
      picker.click();
    });
  }

  function uploadFileToInput(fileInput, file) {
    const dt = new DataTransfer();
    dt.items.add(file);

    Object.defineProperty(fileInput, 'files', {
      value: dt.files,
      writable: true,
      configurable: true,
    });

    fileInput.dispatchEvent(new Event('change', { bubbles: true }));

    const reactKey = Object.keys(fileInput).find(k => k.startsWith('__reactProps$'));
    if (reactKey && fileInput[reactKey]?.onChange) {
      fileInput[reactKey].onChange({ target: fileInput });
    }
  }

  async function fillImages(images, aiImageUrls, manualFiles) {
    const hasManualFiles = manualFiles && manualFiles.length > 0;
    const hasAiImages = aiImageUrls && aiImageUrls.length > 0;
    const hasImages = images && images.length > 0;

    if (!hasManualFiles && !hasAiImages && !hasImages) return false;

    const fileInput = findUploadFileInput();
    if (!fileInput) {
      log('未找到图片上传区域', 'error');
      return false;
    }

    let files = [];

    if (hasManualFiles) {
      log(`使用手动上传的 ${manualFiles.length} 张图片...`);
      files = manualFiles;
    } else if (hasAiImages) {
      log(`使用AI生成的 ${aiImageUrls.length} 张图片...`);
      for (let i = 0; i < aiImageUrls.length; i++) {
        try {
          log(`  下载AI图片 [${i + 1}/${aiImageUrls.length}]...`);
          const file = await downloadImageAsFile(aiImageUrls[i], `ai-product-${i + 1}.png`);
          files.push(file);
          log(`  AI图片 [${i + 1}] 下载完成 (${(file.size / 1024).toFixed(1)}KB)`);
        } catch (err) {
          log(`  AI图片 [${i + 1}] 下载失败: ${err.message}`, 'error');
        }
      }
    } else {
      log(`填充图片: 需要 ${images.length} 张...`);
      files = await pickLocalFiles(images.length);
      if (!files || files.length === 0) {
        log('未选择任何图片，跳过图片上传', 'warn');
        return false;
      }
    }

    log(`准备上传 ${files.length} 张图片...`);
    let uploaded = 0;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      log(`  上传图片 [${i + 1}/${files.length}]: ${file.name} (${(file.size / 1024).toFixed(1)}KB)`);

      const currentInput = findUploadFileInput();
      if (!currentInput) {
        log(`  图片 [${i + 1}] 上传失败: 未找到上传入口`, 'error');
        continue;
      }

      uploadFileToInput(currentInput, file);
      await sleep(2000);
      uploaded++;
      log(`  图片 [${i + 1}] 上传成功`);
    }

    log(`图片: ${uploaded}/${files.length} 张上传`);
    return uploaded > 0;
  }

  // ==================== 分类不支持自动降级 ====================
  async function handleCategoryFallback() {
    const errorEls = $$('span, div, p').filter(el => {
      const t = el.textContent.trim();
      return t.length < 40 && (t.includes('暂不支持') || t.includes('不支持发布') || t.includes('不支持该分类'));
    });

    if (errorEls.length === 0) return false;
    log('检测到 "暂不支持发布此分类"，尝试选择其他分类...');

    const categoryFormItem = findAntFormItem('分类');
    let selector = categoryFormItem?.querySelector('.ant-select-selector');

    if (!selector) {
      const allSelects = $$('.ant-select.ant-select-in-form-item .ant-select-selector');
      if (allSelects.length > 0) selector = allSelects[0];
    }

    if (!selector) {
      log('  未找到分类下拉框', 'warn');
      return false;
    }

    simulateClick(selector);
    await sleep(600);

    const dropdowns = [...document.querySelectorAll('.ant-select-dropdown')]
      .filter(d => d.getBoundingClientRect().width > 0);

    for (const dropdown of dropdowns) {
      const options = [...dropdown.querySelectorAll('.ant-select-item-option')];
      if (options.length >= 2) {
        const target = options[1];
        simulateClick(target);
        log(`  切换分类 → "${target.textContent.trim().substring(0, 20)}"`);
        await sleep(1000);
        return true;
      }
    }

    document.body.click();
    await sleep(100);
    log('  未找到可选的替代分类', 'warn');
    return false;
  }

  // ==================== 填充: 未填的必填下拉框 (auto-select first option) ====================
  async function fillRemainingRequiredSelects() {
    log('扫描未填的必填下拉框...');
    let filled = 0;

    const formItems = $$('.ant-form-item');
    for (const item of formItems) {
      const antSelect = item.querySelector('.ant-select');
      if (!antSelect) continue;

      const placeholder = antSelect.querySelector('.ant-select-selection-placeholder');
      if (!placeholder) continue;

      const alreadySelected = antSelect.querySelector('.ant-select-selection-item');
      if (alreadySelected) continue;

      const rect = antSelect.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;

      const labelEl = item.querySelector('.ant-form-item-label label');
      const labelText = labelEl ? labelEl.textContent.trim().replace(/[*：:\s]/g, '') : placeholder.textContent.trim();

      log(`  发现未填下拉: [${labelText}] → 自动选择第一项...`);

      const ok = await fillAntSelect(item, 'auto');
      if (ok) {
        filled++;
        const selected = antSelect.querySelector('.ant-select-selection-item');
        log(`  [${labelText}] = ${selected ? selected.textContent.trim() : '(已选)'}`);
      } else {
        log(`  [${labelText}] 自动选择失败`, 'warn');
      }
      await sleep(400);
    }

    if (filled > 0) log(`自动填充了 ${filled} 个必填下拉框`);
    return filled > 0;
  }

  // ==================== 填充: 属性规格 (Ant Design Select/Input) ====================
  async function fillAttributes(attrs) {
    if (!attrs || Object.keys(attrs).length === 0) return false;
    log('填充属性规格...');

    let filled = 0;
    for (const [key, value] of Object.entries(attrs)) {
      await sleep(400);
      log(`  查找属性: [${key}]...`);

      const formItem = findAntFormItem(key);
      if (!formItem) {
        log(`  属性 [${key}] 未找到表单项`, 'warn');
        continue;
      }

      const antSelect = formItem.querySelector('.ant-select');
      const hasInput = formItem.querySelector('input.ant-input, textarea.ant-input');

      if (antSelect) {
        const currentText =
          antSelect.querySelector('.ant-select-selection-item')?.textContent?.trim() || '';
        if (currentText && (currentText.includes(String(value)) || String(value).includes(currentText))) {
          filled++;
          log(`  属性 [${key}] = ${currentText} (已自动匹配，跳过)`);
          continue;
        }

        const ok = await fillAntSelect(formItem, String(value));
        if (ok) {
          filled++;
          log(`  属性 [${key}] = ${value} (下拉选择)`);
        } else {
          log(`  属性 [${key}] 下拉选项未匹配 "${value}"`, 'warn');
        }
      } else if (hasInput) {
        const ok = await fillAntInput(formItem, String(value));
        if (ok) {
          filled++;
          log(`  属性 [${key}] = ${value} (输入框)`);
        }
      } else {
        const inp = findNearbyInput(key);
        if (inp) {
          simulateInput(inp, String(value));
          filled++;
          log(`  属性 [${key}] = ${value} (近似匹配)`);
        } else {
          log(`  属性 [${key}] 无可填充元素`, 'warn');
        }
      }
    }

    log(`属性规格: ${filled}/${Object.keys(attrs).length} 填充成功`);
    return filled > 0;
  }

  // ==================== 填充: 商品规格 (ant-select 规格类型 + 规格值) ====================
  async function fillSpecs(specs) {
    if (!specs || specs.length === 0) return false;
    log('填充商品规格...');

    let filled = 0;
    for (let si = 0; si < specs.length; si++) {
      const spec = specs[si];
      log(`  处理规格 [${si}]: ${spec.name || '?'}...`);

      let emptySpecSelect = findEmptySpecSelect();

      if (!emptySpecSelect) {
        const addBtn = $$('button[class*="addBtn"]')[0] ||
                       findElementByText('button', '添加规格类型');
        if (addBtn && !addBtn.disabled) {
          log('  点击"添加规格类型"...');
          simulateClick(addBtn);
          await sleep(800);
          emptySpecSelect = findEmptySpecSelect();
        }
      }

      if (!emptySpecSelect) {
        log('  无可用规格行（可能已达上限）', 'warn');
        break;
      }

      if (spec.name) {
        const selector = emptySpecSelect.querySelector('.ant-select-selector');
        if (selector) {
          simulateClick(selector);
          await sleep(500);

          let selected = false;
          const dropdowns = [...document.querySelectorAll('.ant-select-dropdown')]
            .filter(d => d.getBoundingClientRect().width > 0);

          for (const dropdown of dropdowns) {
            const options = dropdown.querySelectorAll('.ant-select-item-option');
            for (const opt of options) {
              const t = opt.textContent.trim();
              if (t === spec.name || t.includes(spec.name) || spec.name.includes(t)) {
                simulateClick(opt);
                selected = true;
                log(`  规格类型: ${spec.name} → "${t}"`);
                filled++;
                break;
              }
            }
            if (selected) break;
          }

          if (!selected) {
            let customLinked = false;
            for (const dropdown of dropdowns) {
              const customLink = dropdown.querySelector('a') ||
                [...dropdown.querySelectorAll('span, a, div')].find(el =>
                  el.textContent.includes('输入自定义类型') || el.textContent.includes('自定义')
                );
              if (customLink) {
                simulateClick(customLink);
                await sleep(500);
                const customInput = emptySpecSelect.querySelector('input[type="text"]') ||
                  emptySpecSelect.querySelector('input');
                if (customInput) {
                  simulateInput(customInput, spec.name);
                  await sleep(200);
                  customInput.dispatchEvent(new Event('blur', { bubbles: true }));
                  await sleep(500);
                  customLinked = true;
                  filled++;
                  log(`  规格类型: ${spec.name} → 自定义输入`);
                }
                break;
              }
            }
            if (!customLinked) {
              document.body.click();
              await sleep(100);
              log(`  规格类型 "${spec.name}" 未匹配且未找到自定义入口`, 'warn');
              continue;
            }
          }

          await sleep(800);
        }
      }

      if (spec.values && spec.values.length > 0) {
        const specGroup = emptySpecSelect.closest('[class*="groupContainer"]') ||
                          emptySpecSelect.closest('[class*="dragContainer"]');

        for (let vi = 0; vi < spec.values.length; vi++) {
          const rawVal = spec.values[vi];
          const val = typeof rawVal === 'object' ? rawVal.value : rawVal;
          await sleep(500);

          let valInput = null;

          if (specGroup) {
            const allValueInputs = [...specGroup.querySelectorAll(
              'input[id*="propertyValues"][type="text"], input[class*="propertyValueInput"]'
            )].filter(el => el.getBoundingClientRect().width > 0);
            valInput = allValueInputs.find(el => !el.value.trim());
          }

          if (!valInput) {
            const allVisible = $$('input[class*="propertyValueInput"]')
              .filter(el => el.getBoundingClientRect().width > 0);
            valInput = allVisible.find(el => !el.value.trim());
          }

          if (valInput) {
            valInput.focus();
            await sleep(100);

            triggerReactChange(valInput, val);
            await sleep(200);

            valInput.dispatchEvent(new Event('blur', { bubbles: true }));
            await sleep(600);

            if (!valInput.value || valInput.value !== val) {
              simulateTyping(valInput, val);
              await sleep(200);
              valInput.dispatchEvent(new Event('blur', { bubbles: true }));
              await sleep(600);
            }

            filled++;
            log(`  规格值[${vi}]: ${val}`);
          } else {
            log(`  未找到空规格值输入框 for "${val}"`, 'warn');
          }
        }
      }
    }

    log(`商品规格: ${filled} 项填充`);
    return filled > 0;
  }

  function findEmptySpecSelect() {
    const specSelects = $$('[class*="selectInput--"]');
    for (const sel of specSelects) {
      const placeholder = sel.querySelector('.ant-select-selection-placeholder');
      if (placeholder && placeholder.textContent.includes('请选择规格类型')) {
        return sel;
      }
    }
    return null;
  }

  // ==================== 构建 SKU 映射 (规格值 → {price, stock}) ====================
  function buildSkuMap(specs, defaultPrice, defaultStock) {
    const map = {};
    if (!specs) return map;
    for (const spec of specs) {
      if (!spec.values) continue;
      for (const v of spec.values) {
        if (typeof v === 'object') {
          map[v.value] = {
            price: v.price !== undefined ? v.price : defaultPrice,
            stock: v.stock !== undefined ? v.stock : defaultStock,
          };
        } else {
          map[v] = { price: defaultPrice, stock: defaultStock };
        }
      }
    }
    return map;
  }

  // ==================== 填充: SKU 表格 (按行匹配规格值的价格+库存) ====================
  async function fillSkuTable(specs, defaultPrice, defaultStock) {
    const skuTable = $$('[class*="skuTable--"], [class*="skuTableContainer--"]')[0];
    if (!skuTable) return false;

    const skuMap = buildSkuMap(specs, defaultPrice, defaultStock);
    log(`检测到 SKU 表格，映射: ${JSON.stringify(skuMap).substring(0, 100)}...`);
    let filled = 0;

    const rows = skuTable.querySelectorAll('tbody tr');
    for (const row of rows) {
      const cells = row.querySelectorAll('td');
      let rowVariant = '';
      for (const cell of cells) {
        const t = cell.textContent.trim();
        if (t && !cell.querySelector('input')) {
          rowVariant = t;
          break;
        }
      }

      const rowData = skuMap[rowVariant] || { price: defaultPrice, stock: defaultStock };
      log(`  SKU行 "${rowVariant}" → 价格:${rowData.price} 库存:${rowData.stock}`);

      const inputs = [...row.querySelectorAll('input.ant-input')].filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });

      for (const input of inputs) {
        if (input.placeholder === '0.00' && rowData.price !== undefined) {
          const priceStr = String(rowData.price);
          simulateInput(input, priceStr);
          await sleep(100);
          if (input.value !== priceStr) simulateTyping(input, priceStr);
          filled++;
        }
        if (input.placeholder === '0' && rowData.stock !== undefined) {
          const stockStr = String(rowData.stock);
          simulateInput(input, stockStr);
          await sleep(100);
          if (input.value !== stockStr) simulateTyping(input, stockStr);
          filled++;
        }
      }
    }

    if (filled === 0 && rows.length === 0) {
      log('  SKU表格无tbody行，尝试直接匹配所有可见input...');
      const allInputs = [...skuTable.querySelectorAll('input.ant-input')].filter(el =>
        el.getBoundingClientRect().width > 0
      );
      for (const input of allInputs) {
        if (input.placeholder === '0.00' && defaultPrice !== undefined) {
          simulateInput(input, String(defaultPrice));
          filled++;
        }
        if (input.placeholder === '0' && defaultStock !== undefined) {
          simulateInput(input, String(defaultStock));
          filled++;
        }
      }
    }

    log(`SKU表格: ${filled} 个字段填充`);
    return filled > 0;
  }

  // ==================== 填充: 价格 (主价格 或 SKU表格价格) ====================
  async function fillPrice(price) {
    if (price === undefined || price === null) return false;
    log('填充价格: ' + price);

    const priceFormItem = findAntFormItem('价格');
    if (priceFormItem) {
      const input = priceFormItem.querySelector('input.ant-input');
      if (input && input.getBoundingClientRect().width > 0) {
        log(`  找到价格框 (通过label)`);
        simulateInput(input, String(price));
        await sleep(100);
        if (input.value !== String(price)) simulateTyping(input, String(price));
        log('价格填充成功');
        return true;
      }
    }

    const allInputs = $$('input.ant-input');
    const visiblePriceInputs = allInputs.filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.placeholder === '0.00';
    });
    if (visiblePriceInputs.length > 0) {
      const input = visiblePriceInputs[0];
      simulateInput(input, String(price));
      await sleep(100);
      if (input.value !== String(price)) simulateTyping(input, String(price));
      log('价格填充成功 (placeholder匹配)');
      return true;
    }

    log('未找到价格输入框', 'error');
    return false;
  }

  // ==================== 填充: 库存 (无SKU表格时的独立库存字段) ====================
  async function fillStock(stock) {
    if (stock === undefined || stock === null) return false;
    log('填充库存: ' + stock);

    const stockFormItem = findAntFormItem('库存');
    if (stockFormItem) {
      const input = stockFormItem.querySelector('input.ant-input');
      if (input && input.getBoundingClientRect().width > 0) {
        simulateInput(input, String(stock));
        await sleep(100);
        if (input.value !== String(stock)) simulateTyping(input, String(stock));
        log('库存填充成功 (通过label)');
        return true;
      }
    }

    const allInputs = $$('input.ant-input');
    const stockInput = allInputs.find(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.placeholder === '0' &&
             !el.closest('[class*="priceWrap"]');
    });
    if (stockInput) {
      simulateInput(stockInput, String(stock));
      await sleep(100);
      if (stockInput.value !== String(stock)) simulateTyping(stockInput, String(stock));
      log('库存填充成功');
      return true;
    }

    log('未找到独立库存输入框', 'warn');
    return false;
  }

  // ==================== 主填充流程 ====================
  async function autoFill(product) {
    log('========== 开始自动填充 ==========');
    showNotification('开始自动填充...', 'info');

    const results = {};

    const aiImgUrls = product._aiGeneratedImageUrls;
    const manualFiles = product._manualImageFiles;
    if (manualFiles?.length > 0 || aiImgUrls?.length > 0 || product.images?.length > 0) {
      results.images = await fillImages(product.images, aiImgUrls, manualFiles);
      await sleep(CONFIG.FILL_DELAY);
    }

    if (product.title) {
      results.title = await fillTitle(product.title);
      await sleep(CONFIG.FILL_DELAY);
    }

    if (product.description || product.desc) {
      results.description = await fillDescription(product.description || product.desc);
      await sleep(CONFIG.FILL_DELAY);
    }

    log('等待页面智能识别分类...');
    await sleep(3000);

    await handleCategoryFallback();
    await sleep(1000);

    if (product.attributes || product.attrs) {
      results.attributes = await fillAttributes(product.attributes || product.attrs);
      await sleep(CONFIG.FILL_DELAY);
    }

    if (product.specs) {
      results.specs = await fillSpecs(product.specs);
      await sleep(2000);
    }

    if (autoSelectCategory) {
      await fillRemainingRequiredSelects();
      await sleep(CONFIG.FILL_DELAY);
    } else {
      log('分类属性自动选择未开启，跳过未填下拉框');
    }

    const hasSkuTable = $$('[class*="skuTable--"], [class*="skuTableContainer--"]').length > 0;

    if (hasSkuTable) {
      log('检测到 SKU 表格模式...');
      results.skuTable = await fillSkuTable(product.specs, product.price, product.stock);
      await sleep(CONFIG.FILL_DELAY);
    } else {
      if (product.price !== undefined) {
        results.price = await fillPrice(product.price);
        await sleep(CONFIG.FILL_DELAY);
      }
      if (product.stock !== undefined) {
        results.stock = await fillStock(product.stock);
        await sleep(CONFIG.FILL_DELAY);
      }
    }

    const success = Object.values(results).filter(Boolean).length;
    const total = Object.keys(results).length;
    const msg = `填充完成: ${success}/${total} 个字段`;
    log(msg);
    showNotification(msg, success === total ? 'success' : 'warn');
    return results;
  }

  // ==================== 批量管理 ====================
  let productList = [];
  let currentIndex = 0;

  function loadProductList(data) {
    productList = Array.isArray(data) ? data : [data];
    currentIndex = 0;
    updatePanel();
    log(`已加载 ${productList.length} 个商品`);
    showNotification(`已加载 ${productList.length} 个商品`, 'success');
  }

  async function fillCurrent() {
    if (currentIndex >= productList.length) {
      showNotification('所有商品已填充完毕', 'success');
      return;
    }
    await autoFill(productList[currentIndex]);
    updatePanel();
  }

  function nextProduct() {
    if (currentIndex < productList.length - 1) { currentIndex++; updatePanel(); }
  }

  function prevProduct() {
    if (currentIndex > 0) { currentIndex--; updatePanel(); }
  }

  // ==================== 日志 ====================
  const logs = [];

  function log(msg, level = 'info') {
    const time = new Date().toLocaleTimeString();
    logs.push({ time, msg, level });
    console[level === 'warn' ? 'warn' : level === 'error' ? 'error' : 'log'](`[闲鱼铺货] ${msg}`);
    updateLogPanel();
  }

  function showNotification(msg, type = 'info') {
    const colors = { info: '#1890ff', success: '#52c41a', warn: '#faad14', error: '#ff4d4f' };
    const div = document.createElement('div');
    div.style.cssText = `
      position: fixed; top: 20px; left: 50%; transform: translateX(-50%) translateY(-10px);
      z-index: 100000; padding: 12px 24px; border-radius: 8px; color: #fff; font-size: 14px;
      background: ${colors[type]}; box-shadow: 0 4px 12px rgba(0,0,0,0.15);
      transition: all 0.3s; opacity: 0;
    `;
    div.textContent = msg;
    document.body.appendChild(div);
    requestAnimationFrame(() => { div.style.opacity = '1'; div.style.transform = 'translateX(-50%) translateY(0)'; });
    setTimeout(() => {
      div.style.opacity = '0';
      setTimeout(() => div.remove(), 300);
    }, 3000);
  }

  // ==================== UI ====================
  function createPanel() {
    GM_addStyle(`
      #${PANEL_ID} {
        position: fixed; top: 80px; right: 20px; z-index: 99999;
        width: 340px; background: #fff; border-radius: 12px;
        box-shadow: 0 8px 32px rgba(0,0,0,0.12);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        overflow: hidden; font-size: 13px; color: #333; line-height: 1.5;
      }
      #${PANEL_ID} *, #${PANEL_ID} *::before, #${PANEL_ID} *::after {
        box-sizing: border-box;
      }
      #${PANEL_ID}.collapsed { width: 48px; height: 48px; border-radius: 50%; cursor: pointer; }
      #${PANEL_ID}.collapsed .gf-panel-body { display: none; }
      #${PANEL_ID}.collapsed .gf-panel-header { padding: 12px; justify-content: center; }
      #${PANEL_ID}.collapsed .gf-header-text,
      #${PANEL_ID}.collapsed .gf-collapse-btn { display: none; }

      #${PANEL_ID} .gf-panel-header {
        display: flex; align-items: center; justify-content: space-between;
        padding: 14px 16px; background: linear-gradient(135deg, #ff6034, #ee0a24);
        color: #fff; cursor: move; user-select: none;
      }
      #${PANEL_ID} .gf-header-text { font-size: 14px; font-weight: 600; }
      #${PANEL_ID} .gf-collapse-btn { background: none; border: none; color: #fff; cursor: pointer; font-size: 18px; }
      #${PANEL_ID} .gf-panel-body { padding: 12px 16px; max-height: 600px; overflow-y: auto; }
      #${PANEL_ID} input.gf-input,
      #${PANEL_ID} textarea.gf-textarea {
        all: revert !important;
        display: block !important;
        width: 100% !important;
        border: 1px solid #d9d9d9 !important;
        border-radius: 6px !important;
        font-size: 12px !important;
        font-family: Consolas, monospace !important;
        box-sizing: border-box !important;
        background: #fff !important;
        color: #333 !important;
        outline: none !important;
        margin: 0 !important;
        line-height: 1.5 !important;
      }
      #${PANEL_ID} input.gf-input {
        padding: 6px 8px !important;
        height: auto !important;
      }
      #${PANEL_ID} textarea.gf-textarea {
        padding: 8px !important;
        min-height: 80px !important;
        resize: vertical !important;
      }
      #${PANEL_ID} input.gf-input:focus,
      #${PANEL_ID} textarea.gf-textarea:focus {
        border-color: #ff6034 !important;
        box-shadow: none !important;
      }
      #${PANEL_ID} .gf-section { margin-bottom: 12px; }
      #${PANEL_ID} .gf-section-title { font-size: 12px; color: #999; margin-bottom: 6px; font-weight: 500; }

      #${PANEL_ID} .gf-btn {
        display: inline-flex; align-items: center; justify-content: center; gap: 4px;
        padding: 8px 14px; border-radius: 6px; border: none; cursor: pointer;
        font-size: 13px; font-weight: 500; transition: background 0.2s;
      }
      #${PANEL_ID} .gf-btn-primary { background: #ff6034; color: #fff; }
      #${PANEL_ID} .gf-btn-primary:hover { background: #e5542d; }
      #${PANEL_ID} .gf-btn-secondary { background: #f5f5f5; color: #333; }
      #${PANEL_ID} .gf-btn-secondary:hover { background: #e8e8e8; }
      #${PANEL_ID} .gf-btn-warn { background: #faad14; color: #fff; }
      #${PANEL_ID} .gf-btn-warn:hover { background: #d4950f; }
      #${PANEL_ID} .gf-btn:disabled { opacity: 0.5; cursor: not-allowed; }
      #${PANEL_ID} .gf-btn-group { display: flex; gap: 6px; flex-wrap: wrap; }
      #${PANEL_ID} .gf-file-input { display: none; }

      #${PANEL_ID} .gf-toggle-row {
        display: flex; align-items: center; justify-content: space-between;
        padding: 8px 0; border-bottom: 1px solid #f0f0f0; margin-bottom: 8px;
      }
      #${PANEL_ID} .gf-toggle-label { font-size: 12px; color: #333; }
      #${PANEL_ID} .gf-toggle {
        position: relative; width: 36px; height: 20px; border-radius: 10px;
        background: #ccc; cursor: pointer; transition: background 0.2s; flex-shrink: 0;
      }
      #${PANEL_ID} .gf-toggle.active { background: #ff6034; }
      #${PANEL_ID} .gf-toggle::after {
        content: ''; position: absolute; top: 2px; left: 2px;
        width: 16px; height: 16px; border-radius: 50%; background: #fff;
        transition: transform 0.2s; box-shadow: 0 1px 3px rgba(0,0,0,0.2);
      }
      #${PANEL_ID} .gf-toggle.active::after { transform: translateX(16px); }

      #${PANEL_ID} .gf-product-nav {
        display: flex; align-items: center; justify-content: space-between;
        padding: 8px 0; border-top: 1px solid #f0f0f0; margin-top: 8px;
      }
      #${PANEL_ID} .gf-nav-btn {
        background: none; border: 1px solid #d9d9d9; border-radius: 4px;
        padding: 4px 10px; cursor: pointer; font-size: 12px;
      }
      #${PANEL_ID} .gf-nav-btn:hover { border-color: #ff6034; color: #ff6034; }
      #${PANEL_ID} .gf-nav-btn:disabled { opacity: 0.4; cursor: not-allowed; }
      #${PANEL_ID} .gf-nav-info { font-size: 12px; color: #666; }

      #${PANEL_ID} .gf-product-preview {
        background: #fafafa; border-radius: 6px; padding: 8px 10px;
        font-size: 12px; color: #666; max-height: 150px; overflow-y: auto;
        border: 1px solid #f0f0f0; margin-top: 6px;
      }
      #${PANEL_ID} .gf-pv-item { margin-bottom: 2px; }
      #${PANEL_ID} .gf-pv-label { color: #999; }
      #${PANEL_ID} .gf-pv-value { color: #333; margin-left: 4px; }

      #${PANEL_ID} .gf-log-panel {
        max-height: 200px; overflow-y: auto; font-size: 11px;
        background: #1e1e1e; color: #d4d4d4; border-radius: 6px; padding: 8px;
        margin-top: 8px; font-family: Consolas, monospace; word-break: break-all;
      }
      #${PANEL_ID} .gf-log-entry { margin-bottom: 3px; line-height: 1.4; }
      #${PANEL_ID} .gf-log-time { color: #6a9955; }
      #${PANEL_ID} .gf-log-warn { color: #dcdcaa; }
      #${PANEL_ID} .gf-log-error { color: #f44747; }

      #${PANEL_ID} .gf-textarea {
        width: 100%; min-height: 80px; border: 1px solid #d9d9d9; border-radius: 6px;
        padding: 8px; font-size: 12px; resize: vertical; font-family: Consolas, monospace;
        box-sizing: border-box;
      }
      #${PANEL_ID} .gf-textarea:focus { border-color: #ff6034; outline: none; }

      #${PANEL_ID} .gf-field { margin-bottom: 10px; }
      #${PANEL_ID} .gf-field-label {
        font-size: 11px; color: #666; margin-bottom: 4px; display: block;
        font-weight: 500; user-select: none;
      }
      #${PANEL_ID} .gf-ai-status {
        font-size: 12px; color: #666; padding: 8px 0; text-align: center;
      }
      #${PANEL_ID} .gf-ai-status.loading { color: #1890ff; }
      #${PANEL_ID} .gf-ai-status.error { color: #ff4d4f; }
      #${PANEL_ID} .gf-ai-status.success { color: #52c41a; }
      #${PANEL_ID} .gf-img-preview {
        display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px;
      }
      #${PANEL_ID} .gf-img-preview img {
        width: 60px; height: 60px; object-fit: cover; border-radius: 4px; border: 1px solid #e8e8e8;
      }

      #${PANEL_ID} .gf-tabs { display: flex; border-bottom: 1px solid #f0f0f0; margin-bottom: 10px; flex-wrap: wrap; }
      #${PANEL_ID} .gf-tab {
        padding: 6px 10px; font-size: 12px; cursor: pointer;
        border-bottom: 2px solid transparent; color: #999; white-space: nowrap;
      }
      #${PANEL_ID} .gf-tab.active { color: #ff6034; border-bottom-color: #ff6034; }
      #${PANEL_ID} .gf-tab:hover { color: #ff6034; }
      #${PANEL_ID} .gf-tab-content { display: none; }
      #${PANEL_ID} .gf-tab-content.active { display: block; }
    `);

    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <div class="gf-panel-header" id="gf-drag-handle">
        <span class="gf-header-text">🐟 闲鱼铺货助手 v5.0</span>
        <button class="gf-collapse-btn" id="gf-collapse">−</button>
      </div>
      <div class="gf-panel-body">
        <div class="gf-tabs">
          <div class="gf-tab active" data-tab="ai">AI生成</div>
          <div class="gf-tab" data-tab="file">文件导入</div>
          <div class="gf-tab" data-tab="json">JSON粘贴</div>
          <div class="gf-tab" data-tab="settings">设置</div>
        </div>

        <div class="gf-tab-content active" data-tab="ai">
          <div class="gf-section">
            <div class="gf-section-title">描述你想发布的商品</div>
            <textarea class="gf-textarea" id="gf-ai-prompt" placeholder="例如: 我想卖电脑远程重装系统的服务，价格9.9起，支持Win10/Win11/Win7..."></textarea>
            <div class="gf-btn-group" style="margin-top:6px;">
              <button class="gf-btn gf-btn-primary" id="gf-ai-generate">🤖 AI生成商品数据</button>
            </div>
            <div class="gf-ai-status" id="gf-ai-text-status" style="display:none;"></div>
          </div>
          <div class="gf-section" id="gf-ai-result-section" style="display:none;">
            <div class="gf-section-title">生成结果</div>
            <div class="gf-btn-group">
              <button class="gf-btn gf-btn-secondary" id="gf-ai-export-json" style="font-size:11px;padding:5px 10px;">📥 导出JSON文件</button>
            </div>
          </div>
          <div class="gf-section" id="gf-ai-img-section" style="display:none;">
            <div class="gf-section-title">商品图片</div>
            <div class="gf-btn-group">
              <button class="gf-btn gf-btn-secondary" id="gf-ai-gen-images">🎨 AI生成图片</button>
              <button class="gf-btn gf-btn-secondary" id="gf-ai-upload-images">📁 手动上传图片</button>
              <input type="file" class="gf-file-input" id="gf-ai-img-file" accept="image/*" multiple>
            </div>
            <div class="gf-ai-status" id="gf-ai-img-status" style="display:none;"></div>
            <div class="gf-img-preview" id="gf-ai-img-preview"></div>
          </div>
        </div>

        <div class="gf-tab-content" data-tab="file">
          <div class="gf-section">
            <div class="gf-section-title">导入商品数据 (JSON文件)</div>
            <div class="gf-btn-group">
              <button class="gf-btn gf-btn-secondary" id="gf-import-btn">📁 选择文件</button>
              <input type="file" class="gf-file-input" id="gf-file-input" accept=".json">
            </div>
          </div>
        </div>

        <div class="gf-tab-content" data-tab="json">
          <div class="gf-section">
            <div class="gf-section-title">粘贴JSON数据</div>
            <textarea class="gf-textarea" id="gf-json-input" placeholder='粘贴商品JSON...'></textarea>
            <div class="gf-btn-group" style="margin-top:6px;">
              <button class="gf-btn gf-btn-secondary" id="gf-load-json">📋 加载数据</button>
            </div>
          </div>
        </div>

        <div class="gf-tab-content" data-tab="settings">
          <div class="gf-section">
            <div class="gf-section-title">文本AI (DeepSeek)</div>
            <div class="gf-field">
              <label class="gf-field-label">API地址</label>
              <input class="gf-input" id="gf-ai-text-url" placeholder="https://api.deepseek.com/v1/chat/completions">
            </div>
            <div class="gf-field">
              <label class="gf-field-label">模型</label>
              <input class="gf-input" id="gf-ai-text-model" placeholder="deepseek-chat">
            </div>
            <div class="gf-field">
              <label class="gf-field-label">API Key</label>
              <input class="gf-input" id="gf-ai-text-key" type="password" placeholder="sk-...">
            </div>
          </div>
          <div class="gf-section">
            <div class="gf-section-title">图片AI (GPT Image)</div>
            <div class="gf-field">
              <label class="gf-field-label">API地址</label>
              <input class="gf-input" id="gf-ai-img-url" placeholder="https://api.openai.com/v1/images/generations">
            </div>
            <div class="gf-field">
              <label class="gf-field-label">模型</label>
              <input class="gf-input" id="gf-ai-img-model" placeholder="gpt-image-2">
            </div>
            <div class="gf-field">
              <label class="gf-field-label">API Key</label>
              <input class="gf-input" id="gf-ai-img-key" type="password" placeholder="sk-...">
            </div>
          </div>
          <div class="gf-section">
            <div class="gf-section-title">System Prompt (文本AI系统提示词)</div>
            <div class="gf-field">
              <textarea class="gf-textarea" id="gf-ai-system-prompt" style="min-height:120px;font-size:11px;" placeholder="自定义系统提示词..."></textarea>
            </div>
            <div class="gf-btn-group">
              <button class="gf-btn gf-btn-secondary" id="gf-export-prompt" style="font-size:11px;padding:5px 10px;">📋 复制导出</button>
              <button class="gf-btn gf-btn-secondary" id="gf-reset-prompt" style="font-size:11px;padding:5px 10px;">🔄 恢复默认</button>
            </div>
          </div>
          <div class="gf-btn-group">
            <button class="gf-btn gf-btn-primary" id="gf-save-ai-config">💾 保存配置</button>
          </div>
        </div>

        <div class="gf-section">
          <div class="gf-toggle-row">
            <span class="gf-toggle-label">分类属性自动选第一项</span>
            <div class="gf-toggle" id="gf-auto-category"></div>
          </div>
        </div>

        <div class="gf-section" id="gf-product-section" style="display:none;">
          <div class="gf-section-title">当前商品</div>
          <div class="gf-product-preview" id="gf-preview"></div>
          <div class="gf-product-nav">
            <button class="gf-nav-btn" id="gf-prev">◀ 上一个</button>
            <span class="gf-nav-info" id="gf-nav-info">0/0</span>
            <button class="gf-nav-btn" id="gf-next">下一个 ▶</button>
          </div>
        </div>

        <div class="gf-section">
          <div class="gf-btn-group">
            <button class="gf-btn gf-btn-primary" id="gf-fill-btn" disabled>🚀 自动填充</button>
            <button class="gf-btn gf-btn-warn" id="gf-diagnose-btn">🔍 诊断页面</button>
          </div>
        </div>

        <div class="gf-log-panel" id="gf-log-panel"></div>
      </div>
    `;
    document.body.appendChild(panel);

    panel.querySelector('#gf-ai-text-url').value = AI_CONFIG.text.apiUrl;
    panel.querySelector('#gf-ai-text-model').value = AI_CONFIG.text.model;
    panel.querySelector('#gf-ai-text-key').value = AI_CONFIG.text.apiKey;
    panel.querySelector('#gf-ai-img-url').value = AI_CONFIG.image.apiUrl;
    panel.querySelector('#gf-ai-img-model').value = AI_CONFIG.image.model;
    panel.querySelector('#gf-ai-img-key').value = AI_CONFIG.image.apiKey;
    panel.querySelector('#gf-ai-system-prompt').value = AI_CONFIG.text.systemPrompt;

    initPanelEvents(panel);
    initDrag(panel);
  }

  function initPanelEvents(panel) {
    panel.querySelector('#gf-collapse').addEventListener('click', () => panel.classList.toggle('collapsed'));
    panel.addEventListener('click', (e) => {
      if (panel.classList.contains('collapsed') && e.target.closest('.gf-panel-header')) panel.classList.remove('collapsed');
    });

    panel.querySelectorAll('.gf-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        panel.querySelectorAll('.gf-tab').forEach((t) => t.classList.remove('active'));
        panel.querySelectorAll('.gf-tab-content').forEach((c) => c.classList.remove('active'));
        tab.classList.add('active');
        panel.querySelector(`.gf-tab-content[data-tab="${tab.dataset.tab}"]`).classList.add('active');
      });
    });

    panel.querySelector('#gf-import-btn').addEventListener('click', () => panel.querySelector('#gf-file-input').click());

    panel.querySelector('#gf-file-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try { loadProductList(JSON.parse(ev.target.result)); }
        catch (err) { showNotification('JSON解析失败: ' + err.message, 'error'); log('JSON解析失败: ' + err.message, 'error'); }
      };
      reader.readAsText(file);
    });

    panel.querySelector('#gf-load-json').addEventListener('click', () => {
      const text = panel.querySelector('#gf-json-input').value.trim();
      if (!text) { showNotification('请先粘贴JSON数据', 'warn'); return; }
      try { loadProductList(JSON.parse(text)); }
      catch (err) { showNotification('JSON解析失败: ' + err.message, 'error'); log('JSON解析失败: ' + err.message, 'error'); }
    });

    const toggleEl = panel.querySelector('#gf-auto-category');
    if (autoSelectCategory) toggleEl.classList.add('active');
    toggleEl.addEventListener('click', () => {
      autoSelectCategory = !autoSelectCategory;
      toggleEl.classList.toggle('active', autoSelectCategory);
      GM_setValue('autoSelectCategory', autoSelectCategory);
      log(`分类属性自动选择: ${autoSelectCategory ? '已开启' : '已关闭'}`);
    });

    panel.querySelector('#gf-save-ai-config').addEventListener('click', () => {
      AI_CONFIG.text.apiUrl = panel.querySelector('#gf-ai-text-url').value.trim();
      AI_CONFIG.text.model = panel.querySelector('#gf-ai-text-model').value.trim();
      AI_CONFIG.text.apiKey = panel.querySelector('#gf-ai-text-key').value.trim();
      AI_CONFIG.text.systemPrompt = panel.querySelector('#gf-ai-system-prompt').value;
      AI_CONFIG.image.apiUrl = panel.querySelector('#gf-ai-img-url').value.trim();
      AI_CONFIG.image.model = panel.querySelector('#gf-ai-img-model').value.trim();
      AI_CONFIG.image.apiKey = panel.querySelector('#gf-ai-img-key').value.trim();
      saveAIConfig();
      showNotification('AI配置已保存', 'success');
      log('AI配置已保存');
    });

    panel.querySelector('#gf-export-prompt').addEventListener('click', () => {
      const text = panel.querySelector('#gf-ai-system-prompt').value;
      navigator.clipboard.writeText(text).then(() => {
        showNotification('System Prompt 已复制到剪贴板', 'success');
      }).catch(() => {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showNotification('System Prompt 已复制到剪贴板', 'success');
      });
    });

    panel.querySelector('#gf-reset-prompt').addEventListener('click', () => {
      panel.querySelector('#gf-ai-system-prompt').value = DEFAULT_SYSTEM_PROMPT;
      showNotification('已恢复默认 System Prompt（点击保存生效）', 'info');
    });

    panel.querySelector('#gf-ai-generate').addEventListener('click', async () => {
      const prompt = panel.querySelector('#gf-ai-prompt').value.trim();
      if (!prompt) { showNotification('请输入商品描述', 'warn'); return; }
      if (!AI_CONFIG.text.apiKey) { showNotification('请先在设置中配置文本AI的API Key', 'warn'); return; }

      const statusEl = panel.querySelector('#gf-ai-text-status');
      const btn = panel.querySelector('#gf-ai-generate');
      btn.disabled = true;
      statusEl.style.display = 'block';
      statusEl.className = 'gf-ai-status loading';
      statusEl.textContent = '正在调用AI生成商品数据...';
      log('开始调用文本AI生成商品数据...');

      try {
        const products = await callTextAI(prompt);
        loadProductList(products);
        GM_setValue('lastProductData', JSON.stringify(products));
        statusEl.className = 'gf-ai-status success';
        statusEl.textContent = `生成成功! 共 ${products.length} 个商品`;
        log(`AI生成了 ${products.length} 个商品数据`);

        panel.querySelector('#gf-ai-result-section').style.display = 'block';
        panel.querySelector('#gf-ai-img-section').style.display = 'block';
      } catch (err) {
        statusEl.className = 'gf-ai-status error';
        statusEl.textContent = '生成失败: ' + err.message;
        log('AI生成失败: ' + err.message, 'error');
        showNotification('AI生成失败: ' + err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    panel.querySelector('#gf-ai-gen-images').addEventListener('click', async () => {
      if (!AI_CONFIG.image.apiKey) { showNotification('请先在设置中配置图片AI的API Key', 'warn'); return; }
      if (productList.length === 0) { showNotification('请先生成商品数据', 'warn'); return; }

      const product = productList[currentIndex];
      if (!product.imagePrompts || product.imagePrompts.length === 0) {
        showNotification('当前商品没有图片提示词', 'warn');
        return;
      }

      const statusEl = panel.querySelector('#gf-ai-img-status');
      const previewEl = panel.querySelector('#gf-ai-img-preview');
      const btn = panel.querySelector('#gf-ai-gen-images');
      btn.disabled = true;
      statusEl.style.display = 'block';
      previewEl.innerHTML = '';

      const totalPrompts = product.imagePrompts.length;
      const generatedUrls = [];

      for (let i = 0; i < totalPrompts; i++) {
        statusEl.className = 'gf-ai-status loading';
        statusEl.textContent = `正在生成图片 ${i + 1}/${totalPrompts}...`;
        log(`生成图片 [${i + 1}/${totalPrompts}]: ${product.imagePrompts[i].substring(0, 50)}...`);

        try {
          const imgUrl = await generateImageFromPrompt(product.imagePrompts[i]);
          generatedUrls.push(imgUrl);
          const img = document.createElement('img');
          img.src = imgUrl;
          img.title = `图片 ${i + 1}`;
          previewEl.appendChild(img);
          log(`图片 [${i + 1}] 生成成功`);
        } catch (err) {
          log(`图片 [${i + 1}] 生成失败: ${err.message}`, 'error');
          generatedUrls.push(null);
        }
      }

      product._aiGeneratedImageUrls = generatedUrls.filter(Boolean);
      const successCount = product._aiGeneratedImageUrls.length;

      if (successCount > 0) {
        statusEl.className = 'gf-ai-status success';
        statusEl.textContent = `${successCount}/${totalPrompts} 张图片生成完成`;
        showNotification(`${successCount} 张AI图片已生成，填充时将自动使用`, 'success');
      } else {
        statusEl.className = 'gf-ai-status error';
        statusEl.textContent = '所有图片生成失败';
      }
      btn.disabled = false;
    });

    panel.querySelector('#gf-ai-export-json').addEventListener('click', () => {
      if (productList.length === 0) { showNotification('没有可导出的商品数据', 'warn'); return; }
      const exportData = productList.map(p => {
        const clean = { ...p };
        delete clean._aiGeneratedImageUrls;
        delete clean._manualImageFiles;
        return clean;
      });
      const jsonStr = JSON.stringify(exportData, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `goofish-products-${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showNotification('JSON文件已导出', 'success');
      log('商品数据已导出为JSON文件');
    });

    panel.querySelector('#gf-ai-upload-images').addEventListener('click', () => {
      panel.querySelector('#gf-ai-img-file').click();
    });

    panel.querySelector('#gf-ai-img-file').addEventListener('change', (e) => {
      const files = [...e.target.files];
      if (!files.length) return;
      if (productList.length === 0) { showNotification('请先生成商品数据', 'warn'); return; }

      const product = productList[currentIndex];
      product._manualImageFiles = files;
      product._aiGeneratedImageUrls = null;

      const previewEl = panel.querySelector('#gf-ai-img-preview');
      const statusEl = panel.querySelector('#gf-ai-img-status');
      previewEl.innerHTML = '';

      files.forEach((file, i) => {
        const img = document.createElement('img');
        img.src = URL.createObjectURL(file);
        img.title = file.name;
        previewEl.appendChild(img);
      });

      statusEl.style.display = 'block';
      statusEl.className = 'gf-ai-status success';
      statusEl.textContent = `已选择 ${files.length} 张图片，填充时将自动上传`;
      log(`手动选择了 ${files.length} 张图片`);
      e.target.value = '';
    });

    panel.querySelector('#gf-fill-btn').addEventListener('click', fillCurrent);
    panel.querySelector('#gf-diagnose-btn').addEventListener('click', diagnosePage);
    panel.querySelector('#gf-prev').addEventListener('click', prevProduct);
    panel.querySelector('#gf-next').addEventListener('click', nextProduct);
  }

  function initDrag(panel) {
    const handle = panel.querySelector('#gf-drag-handle');
    let isDragging = false, startX, startY, startLeft, startTop;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('.gf-collapse-btn')) return;
      isDragging = true;
      const rect = panel.getBoundingClientRect();
      startX = e.clientX; startY = e.clientY; startLeft = rect.left; startTop = rect.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      panel.style.right = 'auto';
      panel.style.left = startLeft + (e.clientX - startX) + 'px';
      panel.style.top = startTop + (e.clientY - startY) + 'px';
    });
    document.addEventListener('mouseup', () => { isDragging = false; });
  }

  function updatePanel() {
    const section = document.getElementById('gf-product-section');
    const preview = document.getElementById('gf-preview');
    const navInfo = document.getElementById('gf-nav-info');
    const fillBtn = document.getElementById('gf-fill-btn');
    const prevBtn = document.getElementById('gf-prev');
    const nextBtn = document.getElementById('gf-next');

    if (productList.length === 0) {
      section.style.display = 'none';
      fillBtn.disabled = true;
      return;
    }

    section.style.display = 'block';
    fillBtn.disabled = false;
    prevBtn.disabled = currentIndex <= 0;
    nextBtn.disabled = currentIndex >= productList.length - 1;
    navInfo.textContent = `${currentIndex + 1} / ${productList.length}`;

    const p = productList[currentIndex];
    const fields = [
      { label: '标题', value: p.title },
      { label: '描述', value: p.description || p.desc },
      { label: '属性', value: (p.attributes || p.attrs) ? Object.entries(p.attributes || p.attrs).map(([k,v]) => `${k}:${v}`).join(', ') : undefined },
      { label: '规格', value: p.specs ? p.specs.map(s => `${s.name}(${s.values.length})`).join(', ') : undefined },
      { label: '价格', value: p.price },
      { label: 'AI图片', value: p._aiGeneratedImageUrls ? `${p._aiGeneratedImageUrls.length}张已生成` : (p.imagePrompts?.length ? `${p.imagePrompts.length}条提示词待生成` : undefined) },
    ].filter((f) => f.value !== undefined && f.value !== null && f.value !== '');

    preview.innerHTML = fields
      .map((f) => `<div class="gf-pv-item"><span class="gf-pv-label">${f.label}:</span><span class="gf-pv-value">${
        String(f.value).length > 60 ? String(f.value).substring(0, 60) + '...' : f.value
      }</span></div>`)
      .join('');
  }

  function updateLogPanel() {
    const logPanel = document.getElementById('gf-log-panel');
    if (!logPanel) return;
    const recent = logs.slice(-50);
    logPanel.innerHTML = recent
      .map((l) => `<div class="gf-log-entry ${l.level !== 'info' ? 'gf-log-' + l.level : ''}"><span class="gf-log-time">[${l.time}]</span> ${l.msg}</div>`)
      .join('');
    logPanel.scrollTop = logPanel.scrollHeight;
  }

  // ==================== 初始化 ====================
  function init() {
    log('闲鱼铺货助手 v5.0 已加载');
    createPanel();
    const saved = GM_getValue('lastProductData');
    if (saved) {
      try { loadProductList(JSON.parse(saved)); log('已恢复上次数据'); } catch (e) {}
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, CONFIG.PAGE_LOAD_WAIT));
  } else {
    setTimeout(init, CONFIG.PAGE_LOAD_WAIT);
  }
})();
