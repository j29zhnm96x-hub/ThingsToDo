// Smart Add — AI-powered task/project/checklist creation
// Three states: input (type/record) → loading (AI processing) → preview (confirm/create)

import { el } from './dom.js';
import { openModal } from './modal.js';
import { showToast } from './toast.js';
import { t, getLang } from '../utils/i18n.js';
import { router } from '../router.js';
import { buildPrompt, callAI, parseResponse, validateStructure, getSpeechLocale, buildExistingProjectsContext } from '../logic/aiClient.js';
import { tryParse } from '../logic/localParser.js';
import { newTodo, newProject, newChecklistPage, newProjectNote } from '../data/models.js';

let abortController = null;

export async function openSmartAdd(ctx, context) {
  const { modalHost, db } = ctx;
  const settings = await db.settings.get();

  // Capture app language for speech recognition and AI responses
  const appLang = getLang();

  // Check if AI is configured
  if (!settings.aiEnabled || !settings.aiApiKey) {
    showNotConfigured(ctx);
    return;
  }

  let closeModal = null;
  let currentState = 'input';
  let recognition = null;
  let isListening = false;

  // --- State 1: Input ---
  const textarea = el('textarea', {
    class: 'input',
    style: { width: '100%', minHeight: '120px', resize: 'vertical', padding: '12px', borderRadius: '12px', boxSizing: 'border-box' },
    placeholder: t('aiInputPlaceholder')
  });

  const micBtn = el('button', {
    type: 'button',
    class: 'btn',
    style: { padding: '12px', minWidth: '48px', fontSize: '20px', lineHeight: '1' },
    'aria-label': t('aiTapToSpeak'),
    title: t('aiTapToSpeak'),
    onClick: toggleMicrophone
  }, '🎤');

  const micStatus = el('span', { class: 'small', style: { flex: '1', color: 'var(--muted)' } }, '');

  const generateBtn = el('button', {
    type: 'button',
    class: 'btn btn--primary',
    disabled: true,
    onClick: startGeneration
  }, t('aiGenerate'));

  // Enable generate when text is entered
  textarea.addEventListener('input', () => {
    generateBtn.disabled = !textarea.value.trim();
  });

  const inputContent = el('div', { class: 'stack', style: { gap: '12px' } },
    el('div', { class: 'small', style: { color: 'var(--muted)' } }, t('aiSmartAddDesc')),
    textarea,
    el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
      micBtn,
      micStatus,
      el('div', { style: { flex: '1' } }),
      generateBtn
    )
  );

  async function buildContextInfo() {
    const base = { lang: appLang };
    const existingProjects = await buildExistingProjectsContext(db);
    if (context.mode === 'inbox') {
      return { ...base, mode: 'inbox', existingProjects };
    } else if (context.mode === 'project') {
      return {
        ...base,
        mode: 'project',
        projectName: context.project.name,
        projectType: context.project.type || 'default',
        existingProjects
      };
    } else if (context.mode === 'checklist') {
      return {
        ...base,
        mode: 'checklist',
        projectName: context.project.name,
        pageName: context.pageName || 'Untitled',
        defaultUnit: context.project.defaultUnit || '',
        existingProjects
      };
    }
    return { ...base, mode: 'inbox', existingProjects };
  }

  function toggleMicrophone() {
    if (isListening) {
      stopListening();
      return;
    }
    startListening();
  }

  function startListening() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showToast(t('aiMicrophoneNotSupported'));
      return;
    }

    try {
      recognition = new SpeechRecognition();
      recognition.lang = getLangForSpeech();
      recognition.interimResults = true;
      recognition.continuous = true;

      // Track final results separately so long speech accumulates instead of overwriting
      let finalTranscript = '';

      recognition.onresult = (event) => {
        let interimTranscript = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (result.isFinal) {
            finalTranscript += result[0].transcript + ' ';
          } else {
            interimTranscript += result[0].transcript;
          }
        }
        textarea.value = (finalTranscript + interimTranscript).trim();
        textarea.dispatchEvent(new Event('input'));
      };

      recognition.onerror = (event) => {
        console.error('Speech recognition error:', event.error);
        if (event.error === 'not-allowed') {
          showToast(t('aiMicrophoneDenied'));
        }
        stopListening();
      };

      recognition.onend = () => {
        if (isListening) stopListening();
      };

      recognition.start();
      isListening = true;
      micBtn.textContent = '⏹';
      micBtn.style.borderColor = 'var(--danger)';
      micStatus.textContent = t('aiListening');
    } catch (err) {
      showToast(t('aiMicrophoneNotSupported'));
    }
  }

  function stopListening() {
    isListening = false;
    if (recognition) {
      try { recognition.stop(); } catch {}
      recognition = null;
    }
    micBtn.textContent = '🎤';
    micBtn.style.borderColor = '';
    micStatus.textContent = '';
  }

  function getLangForSpeech() {
    return getSpeechLocale(appLang);
  }

  // --- State 2: Loading ---
  function showLoading() {
    currentState = 'loading';
    abortController = new AbortController();
    clearContent(loadingContent);
    modalRef?.();
    // Re-open with loading state
    const ref = openModal(modalHost, {
      title: t('aiSmartAdd'),
      align: 'bottom',
      content: loadingContent,
      preventBackdropClose: true,
      onClose: () => {
        if (abortController) {
          abortController.abort();
          abortController = null;
        }
        if (recognition) stopListening();
      }
    });
    closeModal = ref.close;
  }

  const spinner = el('div', { class: 'spinner', style: { margin: '24px auto', width: '32px', height: '32px', border: '3px solid var(--border)', borderTopColor: 'var(--accent)', borderRadius: '50%', animation: 'spin 0.8s linear infinite' } });
  const loadingLabel = el('div', { class: 'small', style: { textAlign: 'center', color: 'var(--muted)' } }, t('aiGenerating'));
  const cancelLoadingBtn = el('button', {
    type: 'button',
    class: 'btn btn--ghost',
    onClick: () => {
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
      showInput();
    }
  }, t('aiCancel'));

  const loadingContent = el('div', { class: 'stack', style: { gap: '16px', padding: '24px 0', alignItems: 'center' } },
    spinner,
    loadingLabel,
    cancelLoadingBtn
  );

  // Determine default unit for checklist context (shared between preview and edit modal)
  const checklistDefaultUnit = context.mode === 'checklist' && context.project ? (context.project.defaultUnit || '') : '';

  // --- State 3: Preview ---
  function showPreview(parsed) {
    currentState = 'preview';
    const totalItems = countItems(parsed);
    if (totalItems === 0) {
      showToast(t('aiEmptyResponse'));
      showInput();
      return;
    }

    // Build a quantity/unit control row for a checklist item
    function buildQtyRow(item) {
      const effUnit = item.unit || checklistDefaultUnit || '';
      const qtyInput = el('input', {
        type: 'number', class: 'input', min: '0', step: 'any',
        placeholder: '0', inputmode: 'decimal', 'aria-label': 'Qty',
        value: item.qty != null ? String(item.qty) : '',
        style: 'width:56px;padding:2px 6px;font-size:13px;height:28px'
      });
      qtyInput.addEventListener('input', () => {
        const v = qtyInput.value.trim();
        item.qty = v ? parseFloat(v) : null;
      });
      let unitEl;
      if (checklistDefaultUnit) {
        // Default unit is set — show as read-only label, set on item if not already set
        if (!item.unit) item.unit = checklistDefaultUnit;
        unitEl = el('span', { style: 'font-size:13px;color:var(--muted);padding:0 4px;line-height:28px' }, effUnit);
      } else {
        const unitOpts = [
          { value: '', label: '—' },
          { value: 'pcs', label: t('unitPcs') },
          { value: 'kg', label: t('unitKg') },
          { value: 'g', label: t('unitGram') },
          { value: 'l', label: t('unitLit') },
          { value: 'ml', label: t('unitMl') },
          { value: 'pack', label: t('unitPack') },
          { value: 'box', label: t('unitBox') },
          { value: 'm', label: t('unitMetre') },
          { value: 'cm', label: t('unitCm') }
        ];
        const unitSelect = el('select', { class: 'select', style: 'font-size:12px;padding:1px 4px;height:28px', 'aria-label': 'Unit' },
          ...unitOpts.map(u => el('option', { value: u.value, selected: effUnit === u.value ? 'selected' : null }, u.label))
        );
        unitSelect.addEventListener('change', () => {
          item.unit = unitSelect.value || null;
        });
        unitEl = unitSelect;
      }
      return el('div', { style: 'display:flex;align-items:center;gap:4px;margin-top:4px' }, qtyInput, unitEl);
    }

    // Build preview list with checkboxes
    const checkboxes = [];
    const previewItems = [];

    function makeEditableRow(item, cb, icon, title, typeLabel, subText, extraClass, extraChildren) {
      const row = createPreviewRow(cb, icon, title, typeLabel, subText, extraClass, extraChildren);
      row.addEventListener('click', (e) => {
        if (e.target.closest('input[type="checkbox"]')) return;
        if (e.target.closest('input[type="number"], select')) return;
        openEditItemModal(item, row);
      });
      return row;
    }

    // Tasks — in checklist mode these are items with qty/unit
    for (const task of parsed.tasks) {
      const cb = createCheckbox(true);
      checkboxes.push(cb);
      const extra = context.mode === 'checklist' ? null : [renderPriorityDots(task)];
      const qtyChildren = context.mode === 'checklist' ? [buildQtyRow(task)] : null;
      const allExtra = extra || qtyChildren ? [...(extra || []), ...(qtyChildren || [])] : null;
      const dueLine = task.dueDate ? (task.dueTime ? `${task.dueDate} ${task.dueTime}` : task.dueDate) : '';
      const subText = [dueLine, task.notes].filter(Boolean).join('\n');
      previewItems.push(makeEditableRow(task, cb, '📄', task.title, t('aiTask'), subText, null, allExtra));
    }

    // Projects
    for (const proj of parsed.projects) {
      const cb = createCheckbox(true);
      checkboxes.push(cb);
      const sub = [];
      if (proj.tasks.length) sub.push(...proj.tasks.map(t => '  · ' + t.title));
      if (proj.subProjects.length) sub.push(...proj.subProjects.map(sp => '  📁 ' + sp.name + (sp.tasks.length ? ` (${sp.tasks.length} tasks)` : '')));
      if (proj.pages.length) sub.push(...proj.pages.map(p => {
        const itemsStr = p.items.map(i => {
          let s = i.title;
          if (i.qty != null) s += ` (${i.qty}${i.unit ? ' ' + i.unit : ''})`;
          return s;
        }).join(', ');
        return '  📋 ' + p.name + (itemsStr ? ': ' + itemsStr : '');
      }));
      previewItems.push(makeEditableRow(proj, cb, '📁', proj.name, t('aiProject'), sub.join('\n'), proj.type === 'checklist' ? 'checklist' : 'project'));
    }

    // Checklist pages (only relevant in checklist mode)
    for (const cp of parsed.checklistPages) {
      const cb = createCheckbox(true);
      checkboxes.push(cb);
      const items = cp.items.map(i => {
        let s = '  · ' + i.title;
        if (i.qty != null) s += ` (${i.qty}${i.unit ? ' ' + i.unit : ''})`;
        return s;
      }).join('\n');
      previewItems.push(makeEditableRow(cp, cb, '📋', cp.name, t('aiChecklistPage'), items));
    }

    // Add to Project (existing project, add tasks)
    for (const ap of parsed.addToProject) {
      const cb = createCheckbox(true);
      checkboxes.push(cb);
      const sub = ap.tasks.map(t => '  · ' + t.title).join('\n');
      previewItems.push(makeEditableRow(ap, cb, '📌', ap.projectName, '→ ' + t('aiProject'), sub));
    }

    // Add to Checklist Page (existing project+page, add items)
    for (const acp of parsed.addToChecklistPage) {
      const cb = createCheckbox(true);
      checkboxes.push(cb);
      const sub = acp.items.map(i => {
        let s = '  · ' + i.title;
        if (i.qty != null) s += ` (${i.qty}${i.unit ? ' ' + i.unit : ''})`;
        return s;
      }).join('\n');
      previewItems.push(makeEditableRow(acp, cb, '📌', acp.projectName + ' › ' + acp.pageName, '→ ' + t('aiChecklistPage'), sub));
    }

    // Move tasks
    for (const mt of parsed.moveTasks) {
      const cb = createCheckbox(true);
      checkboxes.push(cb);
      previewItems.push(makeEditableRow(mt, cb, '↗️', mt.taskTitle, '→ ' + mt.targetProject, mt.targetPage ? 'tab: ' + mt.targetPage : ''));
    }

    // Notes
    for (const n of parsed.notes) {
      const cb = createCheckbox(true);
      checkboxes.push(cb);
      previewItems.push(makeEditableRow(n, cb, '📝', n.text, t('aiNote'), ''));
    }

    const selectAllCb = el('input', { type: 'checkbox', checked: 'checked', 'aria-label': 'Select all' });
    selectAllCb.addEventListener('change', () => {
      const checked = selectAllCb.checked;
      for (const cb of checkboxes) cb.checked = checked;
    });

    const previewContent = el('div', { class: 'stack', style: { gap: '8px' } },
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' } },
        selectAllCb,
        el('span', { class: 'small', style: { fontWeight: '600' } }, t('aiItemsFound', { n: totalItems }))
      ),
      el('div', { class: 'stack', style: { gap: '4px', maxHeight: '50vh', overflowY: 'auto' } }, ...previewItems)
    );

    modalRef?.();
    const ref = openModal(modalHost, {
      title: t('aiPreviewTitle'),
      align: 'bottom',
      content: previewContent,
      onClose: () => {
        const checked = checkboxes.filter(cb => cb.checked);
        if (checked.length > 0) {
          return confirmOverlay(
            `${checked.length} item(s) will be lost if you close.`,
            'Discard'
          );
        }
        return true;
      },
      actions: [
        { label: t('aiCancel'), class: 'btn btn--ghost', onClick: async () => {
          if (recognition) stopListening();
          const checked = checkboxes.filter(cb => cb.checked);
          if (checked.length > 0) {
            const ok = await confirmOverlay(
              `${checked.length} item(s) will not be created.`,
              'Discard'
            );
            if (!ok) return false; // Stay on preview
          }
          return true;
        } },
        { label: t('aiCreateSelected'), class: 'btn btn--primary', onClick: async () => {
          const selected = [];
          const cbArray = checkboxes;
          let idx = 0;

          for (const task of parsed.tasks) {
            if (cbArray[idx]?.checked) selected.push({ type: 'task', data: task });
            idx++;
          }
          for (const proj of parsed.projects) {
            if (cbArray[idx]?.checked) selected.push({ type: 'project', data: proj });
            idx++;
          }
          for (const cp of parsed.checklistPages) {
            if (cbArray[idx]?.checked) selected.push({ type: 'checklistPage', data: cp });
            idx++;
          }
          for (const ap of parsed.addToProject) {
            if (cbArray[idx]?.checked) selected.push({ type: 'addToProject', data: ap });
            idx++;
          }
          for (const acp of parsed.addToChecklistPage) {
            if (cbArray[idx]?.checked) selected.push({ type: 'addToChecklistPage', data: acp });
            idx++;
          }
          for (const mt of parsed.moveTasks) {
            if (cbArray[idx]?.checked) selected.push({ type: 'moveTask', data: mt });
            idx++;
          }
          for (const n of parsed.notes) {
            if (cbArray[idx]?.checked) selected.push({ type: 'note', data: n });
            idx++;
          }

          if (selected.length === 0) {
            showToast(t('aiNoInput'));
            return false;
          }

          try {
            await createSelected(ctx, context, selected);
            showToast(t('aiCreated', { n: selected.length }));
            router.refresh();
            return true;
          } catch (err) {
            showToast(t('aiError', { msg: err.message }));
            return false;
          }
        } }
      ]
    });
    closeModal = ref.close;
  }

  function createCheckbox(checked) {
    return el('input', { type: 'checkbox', checked: checked ? 'checked' : null, style: { flexShrink: '0', width: '18px', height: '18px' } });
  }

  const PRIORITY_COLORS = { URGENT: '#ef4444', P0: '#ef4444', P1: '#f97316', P2: '#eab308', P3: '#22c55e' };
  const PRIORITY_ORDER = ['URGENT', 'P0', 'P1', 'P2', 'P3'];

  function renderPriorityDots(item, row) {
    const current = item.priority || 'P2';
    const container = el('div', { style: 'display:flex;align-items:center;gap:12px;margin-top:6px' });
    container.className = 'ai-priority-dots';
    for (const p of PRIORITY_ORDER) {
      const color = PRIORITY_COLORS[p];
      const dot = el('span', {
        style: {
          display: 'inline-block', width: '20px', height: '20px', borderRadius: '50%',
          background: color, cursor: 'pointer', flexShrink: 0,
          border: current === p ? '2px solid var(--text)' : '2px solid transparent',
          transition: 'transform 150ms ease', boxSizing: 'border-box'
        },
        onClick: (e) => {
          e.stopPropagation();
          item.priority = p;
          // Update visual: remove border from all, highlight selected
          Array.from(container.children).forEach((d, i) => {
            d.style.border = PRIORITY_ORDER[i] === p ? '2px solid var(--text)' : '2px solid transparent';
          });
        }
      });
      container.appendChild(dot);
    }
    return container;
  }

  function createPreviewRow(checkbox, icon, title, typeLabel, subText, extraClass, extraChildren) {
    const titleEl = el('div', { style: { fontWeight: '500', fontSize: '14px', wordBreak: 'break-word' } }, icon + ' ' + title);
    const contentChildren = [
      titleEl,
      el('div', { class: 'small', style: { color: 'var(--muted)' } }, typeLabel)
    ];
    if (subText) {
      contentChildren.push(el('div', { class: 'small', style: { color: 'var(--muted)', marginTop: '4px', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '60px', overflow: 'hidden' } }, subText));
    }
    if (extraChildren && extraChildren.length) {
      contentChildren.push(...extraChildren);
    }
    const row = el('div', {
      class: 'card' + (extraClass ? ' card--' + extraClass : ''),
      style: { display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '10px 12px', margin: '0', cursor: 'pointer' }
    },
      checkbox,
      el('div', { style: { flex: '1', minWidth: '0' } }, ...contentChildren)
    );
    // Store titleEl so edit can update it
    row._titleEl = titleEl;
    return row;
  }

  function openEditItemModal(item, row) {
    if (!row || !row._titleEl) return;
    const titleField = item.title !== undefined ? 'title' : item.text !== undefined ? 'text' : item.taskTitle !== undefined ? 'taskTitle' : item.projectName !== undefined ? 'projectName' : 'name';
    const currentTitle = item[titleField] || '';
    const hasNotes = item.notes !== undefined;
    const isChecklistItem = item.qty !== undefined || item.unit !== undefined || context.mode === 'checklist';
    const iconMatch = row._titleEl.textContent.match(/^(\S+\s)/);
    const icon = iconMatch ? iconMatch[1] : '📄 ';

    // Check if qty/unit are applicable (checklist items)
    let qtyRow = null;
    if (isChecklistItem) {
      const effUnit = item.unit || checklistDefaultUnit || '';
      const qtyInput = el('input', {
        type: 'number', class: 'input', min: '0', step: 'any',
        placeholder: '0', inputmode: 'decimal', 'aria-label': 'Qty',
        value: item.qty != null ? String(item.qty) : '',
        style: 'width:70px'
      });
      let unitEl;
      if (checklistDefaultUnit) {
        if (!item.unit) item.unit = checklistDefaultUnit;
        unitEl = el('span', { style: 'font-size:14px;color:var(--muted);padding:0 6px;line-height:36px' }, effUnit);
      } else {
        const unitOpts = [
          { value: '', label: '—' },
          { value: 'pcs', label: t('unitPcs') },
          { value: 'kg', label: t('unitKg') },
          { value: 'g', label: t('unitGram') },
          { value: 'l', label: t('unitLit') },
          { value: 'ml', label: t('unitMl') },
          { value: 'pack', label: t('unitPack') },
          { value: 'box', label: t('unitBox') },
          { value: 'm', label: t('unitMetre') },
          { value: 'cm', label: t('unitCm') }
        ];
        const unitSelect = el('select', { class: 'select', 'aria-label': 'Unit' },
          ...unitOpts.map(u => el('option', { value: u.value, selected: effUnit === u.value ? 'selected' : null }, u.label))
        );
        unitSelect.addEventListener('change', () => { item.unit = unitSelect.value || null; });
        unitEl = unitSelect;
      }
      qtyRow = el('div', { style: 'display:flex;align-items:center;gap:8px' },
        el('span', { style: 'font-size:14px;font-weight:500;min-width:40px' }, t('qty') || 'Qty'),
        qtyInput,
        unitEl
      );
      // Wire qty input to item
      qtyInput.addEventListener('input', () => {
        const v = qtyInput.value.trim();
        item.qty = v ? parseFloat(v) : null;
      });
    }

    // Build a floating edit overlay inside the preview modal
    const input = el('input', { type: 'text', class: 'input', value: currentTitle, 'aria-label': 'Title' });
    const notesInput = hasNotes
      ? el('textarea', { class: 'input', rows: 3, style: 'margin-top:8px', 'aria-label': 'Notes' }, item.notes || '')
      : null;

    const overlay = el('div', { style: 'position:absolute;inset:0;z-index:30;background:var(--bg);display:flex;flex-direction:column;padding:24px 16px;gap:12px;overflow-y:auto' },
      el('div', { style: 'font-weight:600;font-size:15px;margin-bottom:4px' }, 'Edit ' + (item.title !== undefined ? 'task' : 'item')),
      input,
      qtyRow || null,
      notesInput || null,
      el('div', { style: 'display:flex;gap:8px;margin-top:4px' },
        el('button', { type: 'button', class: 'btn btn--primary', style: 'flex:1' }, t('save') || 'Save'),
        el('button', { type: 'button', class: 'btn btn--ghost', style: 'flex:1' }, t('cancel') || 'Cancel')
      )
    );

    // Find the scrollable preview container and append overlay
    document.body.appendChild(overlay);
    // Focus title input
    setTimeout(() => input.focus(), 150);

    // Save button
    overlay.querySelector('.btn--primary').addEventListener('click', (e) => {
      e.stopPropagation();
      const newTitle = input.value.trim() || currentTitle;
      item[titleField] = newTitle;
      if (notesInput) item.notes = notesInput.value.trim() || '';
      overlay.remove();
      row._titleEl.textContent = icon + newTitle;
    });

    // Cancel button
    overlay.querySelector('.btn--ghost').addEventListener('click', (e) => {
      e.stopPropagation();
      overlay.remove();
    });
  }

  function confirmOverlay(msg, dangerLabel) {
    return new Promise((resolve) => {
      const overlay = el('div', { style: 'position:fixed;inset:0;z-index:50;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;padding:24px' },
        el('div', { style: 'background:var(--surface);border-radius:16px;padding:24px;max-width:320px;width:100%;box-shadow:0 24px 80px rgba(0,0,0,0.4)' },
          el('div', { class: 'small', style: 'margin-bottom:16px' }, msg),
          el('div', { style: 'display:flex;gap:8px' },
            el('button', { type: 'button', class: 'btn btn--ghost', style: 'flex:1', onClick: () => { overlay.remove(); resolve(false); } }, t('cancel') || 'Cancel'),
            el('button', { type: 'button', class: 'btn btn--danger', style: 'flex:1', onClick: () => { overlay.remove(); resolve(true); } }, dangerLabel || 'Discard')
          )
        )
      );
      document.body.appendChild(overlay);
    });
  }

  function countItems(parsed) {
    return parsed.tasks.length + parsed.projects.length + parsed.checklistPages.length + parsed.notes.length + parsed.addToProject.length + parsed.addToChecklistPage.length + parsed.moveTasks.length;
  }

  function clearContent(content) {
    // no-op — we close and reopen modal instead
  }

  let modalRef = null;

  // --- Main flow: start generation ---
  // Fallback: parse qty/unit from title text if AI didn't extract it
  function fallbackParseQty(parsed) {
    // Map word numbers to digits (English + user's language)
    const WORD_NUMBERS = {
      zero:0, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10,
      eleven:11, twelve:12, thirteen:13, fourteen:14, fifteen:15, sixteen:16, seventeen:17, eighteen:18, nineteen:19,
      twenty:20, thirty:30, forty:40, fifty:50, sixty:60, seventy:70, eighty:80, ninety:90, hundred:100,
      jedan:1, dva:2, tri:3, četiri:4, pet:5, šest:6, sedam:7, osam:8, devet:9, deset:10,
      jedanaest:11, dvanaest:12, trinaest:13, četrnaest:14, petnaest:15, šesnaest:16, sedamnaest:17, osamnaest:18, devetnaest:19,
      dvadeset:20, trideset:30, četrdeset:40, pedeset:50, šezdeset:60, sedamdeset:70, osamdeset:80, devedeset:90, sto:100,
      uno:1, dos:2, tres:3, cuatro:4, cinco:5, seis:6, siete:7, ocho:8, nueve:9, diez:10
    };
    const parseWordQty = (s) => {
      const lower = s.toLowerCase();
      return WORD_NUMBERS[lower] != null ? WORD_NUMBERS[lower] : null;
    };

    const unitPat = '(kg|g|ml|m|cm|kile?|kila?|lit(?:re?|ra?|ri?|ar?)|l|pcs|uds|kom(?:ad[au]?)?|pz|Stk|pack|paq|pak|conf|Pack|box|caja|kut|scat|Box|pieces?|liters|litres)';
    const normalizeUnit = (u) => {
      const map = { uds:'pcs', kom:'pcs', pz:'pcs', stk:'pcs', pieces:'pcs', piece:'pcs', lit:'l', l:'l', litres:'l', liters:'l', paq:'pack', pak:'pack', conf:'pack', pack:'pack', caja:'box', kut:'box', scat:'box', box:'box', kilogram:'kg', grams:'g', kile:'kg', kila:'kg' };
      return map[u.toLowerCase()] || u.toLowerCase();
    };
    // Clean leading prepositions/articles and capitalize first letter
    const cleanTitle = (t) => {
      const cleaned = t.replace(/^(?:of\s+|the\s+|di\s+|de\s+|od\s+|a\s+|an\s+)/i, '').trim();
      return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : cleaned;
    };
    const tryParse = (raw) => {
      const s = raw.trim();

      // Patterns with digit or word numbers
      // anyQtyPat has 2 capture groups: [1]=digit, [2]=word
      const qtyDigit = '(\\d+(?:\\.\\d+)?)';
      const qtyWord = '(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|jedan|dva|tri|četiri|pet|šest|sedam|osam|devet|deset|jedanaest|dvanaest|trinaest|četrnaest|petnaest|šesnaest|sedamnaest|osamnaest|devetnaest|dvadeset|trideset|četrdeset|pedeset|šezdeset|sedamdeset|osamdeset|devedeset|sto|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)';
      const anyQty = `(?:${qtyDigit}|${qtyWord})`;

      // Pattern 1: "2 L of milk", "five pieces of bread" (qty + unit + rest)
      // Groups: [1]=digit, [2]=word, [3]=unit, [4]=title
      const m1 = s.match(new RegExp('^' + anyQty + '\\s*' + unitPat + '\\s+(.+)', 'i'));
      if (m1) {
        const qty = m1[1] != null ? parseFloat(m1[1]) : parseWordQty(m1[2]);
        if (qty != null) return { qty, unit: normalizeUnit(m1[3]), title: cleanTitle(m1[4]) };
      }

      // Pattern 2: "milk — 2 L", "milk - 2l", "oranges 25 pieces" (rest + qty + unit)
      // Groups: [1]=title, [2]=digit, [3]=word, [4]=unit
      const m2 = s.match(new RegExp('^(.+?)\\s*[-–—]?\\s+' + anyQty + '\\s*' + unitPat + '$', 'i'));
      if (m2) {
        const qty = m2[2] != null ? parseFloat(m2[2]) : parseWordQty(m2[3]);
        if (qty != null) return { qty, unit: normalizeUnit(m2[4]), title: cleanTitle(m2[1]) };
      }

      // Pattern 3: "3 apples", "five oranges" (qty + word, no unit)
      // Groups: [1]=digit, [2]=word, [3]=title
      const m3 = s.match(new RegExp('^' + anyQty + '\\s+(.+)', 'i'));
      if (m3) {
        const qty = m3[1] != null ? parseFloat(m3[1]) : parseWordQty(m3[2]);
        if (qty != null) return { qty, unit: null, title: cleanTitle(m3[3]) };
      }

      return null;
    };
    // Process tasks in checklist mode
    if (context.mode === 'checklist') {
      for (const task of parsed.tasks) {
        if (task.qty == null && task.unit == null) {
          const parsed2 = tryParse(task.title || '');
          if (parsed2) {
            task.qty = parsed2.qty;
            task.unit = parsed2.unit || (checklistDefaultUnit || null);
            task.title = parsed2.title;
          }
        }
      }
    }
    // Process items inside pages (both new and add-to-existing)
    const processItems = (items) => {
      for (const i of items) {
        if (i.qty == null && i.unit == null) {
          const parsed2 = tryParse(i.title || '');
          if (parsed2) {
            i.qty = parsed2.qty;
            i.unit = parsed2.unit || (checklistDefaultUnit || null);
            i.title = parsed2.title;
          }
        }
      }
    };
    for (const proj of parsed.projects) {
      if (proj.type === 'checklist' && proj.pages) {
        for (const p of proj.pages) processItems(p.items || []);
      }
    }
    for (const cp of parsed.checklistPages) processItems(cp.items || []);
    for (const acp of parsed.addToChecklistPage) processItems(acp.items || []);
  }

  async function startGeneration() {
    const text = textarea.value.trim();
    if (!text) {
      showToast(t('aiNoInput'));
      return;
    }

    if (recognition) stopListening();

    showLoading();

    try {
      const contextInfo = await buildContextInfo();
      // Try local parser first for simple commands (faster, free, works offline)
      const localResult = tryParse(text, contextInfo);
      if (localResult) {
        const validated = validateStructure(localResult);
        fallbackParseQty(validated);
        showPreview(validated);
        return;
      }
      // Fall back to AI for complex requests
      const { systemPrompt, userPrompt } = await buildPrompt(contextInfo, text);
      const settings = await db.settings.get();
      const raw = await callAI(settings, systemPrompt, userPrompt);
      const parsed = parseResponse(raw);
      const validated = validateStructure(parsed);
      fallbackParseQty(validated);
      showPreview(validated);
    } catch (err) {
      showToast(t('aiError', { msg: err.message }));
      showInput();
    }
  }

  // --- Show input state ---
  function showInput() {
    currentState = 'input';
    abortController = null;
    modalRef?.();
    openInputModal();
  }

  function openInputModal() {
    const ref = openModal(modalHost, {
      title: t('aiSmartAdd'),
      align: 'bottom',
      content: inputContent,
      onClose: () => {
        if (recognition) stopListening();
        if (abortController) {
          abortController.abort();
          abortController = null;
        }
      }
    });
    closeModal = ref.close;
    modalRef = () => ref.close();
    // Focus textarea
    setTimeout(() => textarea.focus(), 200);
  }

  // Start with input modal
  openInputModal();

  // Auto-start microphone if context requests it (long-press quick voice)
  if (context.startMic) {
    setTimeout(() => startListening(), 300);
  }
}

// --- Not configured modal ---
function showNotConfigured(ctx) {
  const { modalHost } = ctx;
  const content = el('div', { class: 'stack', style: { gap: '12px' } },
    el('div', { class: 'small', style: { color: 'var(--muted)' } }, t('aiNotConfiguredMsg')),
    el('button', {
      type: 'button',
      class: 'btn btn--primary',
      onClick: () => {
        location.hash = '#settings';
        return true;
      }
    }, t('aiOpenSettings'))
  );

  openModal(modalHost, {
    title: t('aiSmartAdd'),
    align: 'bottom',
    content,
    actions: [
      { label: t('cancel'), class: 'btn btn--ghost', onClick: () => true }
    ]
  });
}

// --- Create selected items in DB ---
async function createSelected(ctx, context, selected) {
  const { db } = ctx;
  const results = [];

  for (const item of selected) {
    if (item.type === 'task') {
      const todo = newTodo({
        title: item.data.title,
        projectId: context.mode === 'inbox' ? null : context.project?.id || null
      });
      // When in a checklist page, assign to the current page
      if (context.mode === 'checklist' && context.pageId) {
        todo.pageId = context.pageId;
      }
      applyTodoFields(todo, item.data);
      await db.todos.put(todo);
      results.push(todo);
    }

    else if (item.type === 'project') {
      const projData = item.data;
      const proj = newProject({
        name: projData.name,
        type: projData.type || 'default',
        parentId: context.mode === 'project' ? context.project.id : null,
        useSuggestions: projData.type === 'checklist',
        enableQtyUnits: projData.enableQtyUnits || false,
        keepCompletedItems: projData.keepCompletedItems || false
      });
      await db.projects.put(proj);
      results.push(proj);

      // Create project tasks
      if (projData.tasks && projData.tasks.length) {
        for (const taskData of projData.tasks) {
          const todo = newTodo({ title: taskData.title, projectId: proj.id });
          applyTodoFields(todo, taskData);
          await db.todos.put(todo);
          results.push(todo);
        }
      }

      // Create sub-projects recursively
      if (projData.subProjects && projData.subProjects.length) {
        for (const spData of projData.subProjects) {
          const sp = newProject({
            name: spData.name,
            type: spData.type || 'default',
            parentId: proj.id
          });
          await db.projects.put(sp);
          results.push(sp);
          // Create sub-project tasks
          if (spData.tasks && spData.tasks.length) {
            for (const taskData of spData.tasks) {
              const todo = newTodo({ title: taskData.title, projectId: proj.id });
              applyTodoFields(todo, taskData);
              await db.todos.put(todo);
              results.push(todo);
            }
          }
          // Recurse deeper sub-projects
          if (spData.subProjects && spData.subProjects.length) {
            await createSubProjectsRecursive(db, sp, spData.subProjects, results);
          }
        }
      }

      // Create checklist pages
      if (projData.type === 'checklist' && projData.pages && projData.pages.length) {
        for (let i = 0; i < projData.pages.length; i++) {
          const pageData = projData.pages[i];
          const page = newChecklistPage({ projectId: proj.id, name: pageData.name });
          page.order = i;
          await db.checklistPages.put(page);
          results.push(page);

          if (pageData.items && pageData.items.length) {
            for (let j = 0; j < pageData.items.length; j++) {
              const itemData = pageData.items[j];
              const item = newTodo({ title: itemData.title, projectId: proj.id, pageId: page.id });
              item.order = j;
              item.notes = itemData.notes || '';
              if (itemData.qty) item.itemQuantity = parseFloat(itemData.qty);
              if (itemData.unit) item.itemUnit = String(itemData.unit);
              await db.todos.put(item);
              results.push(item);
            }
          }
        }
      }
    }

    else if (item.type === 'checklistPage') {
      // Only valid in checklist context
      if (context.mode === 'checklist' && context.project) {
        const pages = await db.checklistPages.listByProject(context.project.id);
        const cpData = item.data;
        const page = newChecklistPage({ projectId: context.project.id, name: cpData.name || 'List' });
        page.order = pages.length;
        await db.checklistPages.put(page);
        results.push(page);

          if (cpData.items && cpData.items.length) {
            for (let j = 0; j < cpData.items.length; j++) {
              const itemData = cpData.items[j];
              const todo = newTodo({ title: itemData.title, projectId: context.project.id, pageId: page.id });
              todo.order = j;
              todo.notes = itemData.notes || '';
              if (itemData.qty) todo.itemQuantity = parseFloat(itemData.qty);
              if (itemData.unit) todo.itemUnit = String(itemData.unit);
              await db.todos.put(todo);
              results.push(todo);
            }
          }
      }
    }

    else if (item.type === 'addToProject') {
      // Find existing project by name (case-insensitive)
      const projects = await db.projects.list();
      const match = projects.find(p => p.name.toLowerCase() === item.data.projectName.toLowerCase());
      if (match) {
        for (const taskData of item.data.tasks) {
          const todo = newTodo({ title: taskData.title, projectId: match.id });
          applyTodoFields(todo, taskData);
          await db.todos.put(todo);
          results.push(todo);
        }
      } else {
        // Project not found — create it as a new project with these tasks
        const proj = newProject({ name: item.data.projectName, type: 'default' });
        await db.projects.put(proj);
        results.push(proj);
        for (const taskData of item.data.tasks) {
          const todo = newTodo({ title: taskData.title, projectId: proj.id });
          applyTodoFields(todo, taskData);
          await db.todos.put(todo);
          results.push(todo);
        }
      }
    }

    else if (item.type === 'addToChecklistPage') {
      // Find existing project by name
      const projects = await db.projects.list();
      const matchProj = projects.find(p => p.name.toLowerCase() === item.data.projectName.toLowerCase());
      if (matchProj) {
        // Find the page by name
        const pages = await db.checklistPages.listByProject(matchProj.id);
        const matchPage = pages.find(p => (p.name || '').toLowerCase() === item.data.pageName.toLowerCase());
        const pageId = matchPage ? matchPage.id : null;
        if (!matchPage) {
          // Create the page if it doesn't exist
          const newPage = newChecklistPage({ projectId: matchProj.id, name: item.data.pageName });
          newPage.order = pages.length;
          await db.checklistPages.put(newPage);
          const items = item.data.items;
          for (let j = 0; j < items.length; j++) {
            const todo = newTodo({ title: items[j].title, projectId: matchProj.id, pageId: newPage.id });
            todo.order = j;
            todo.notes = items[j].notes || '';
            if (items[j].qty) todo.itemQuantity = parseFloat(items[j].qty);
            if (items[j].unit) todo.itemUnit = String(items[j].unit);
            await db.todos.put(todo);
            results.push(todo);
          }
        } else {
          for (const itemData of item.data.items) {
            const todo = newTodo({ title: itemData.title, projectId: matchProj.id, pageId });
            todo.notes = itemData.notes || '';
            if (itemData.qty) todo.itemQuantity = parseFloat(itemData.qty);
            if (itemData.unit) todo.itemUnit = String(itemData.unit);
            await db.todos.put(todo);
            results.push(todo);
          }
        }
      } else {
        // Project not found — fallback: create checklist project with the page
        const proj = newProject({ name: item.data.projectName, type: 'checklist' });
        await db.projects.put(proj);
        results.push(proj);
        const page = newChecklistPage({ projectId: proj.id, name: item.data.pageName });
        page.order = 0;
        await db.checklistPages.put(page);
        results.push(page);
        for (let j = 0; j < item.data.items.length; j++) {
          const itemData = item.data.items[j];
          const todo = newTodo({ title: itemData.title, projectId: proj.id, pageId: page.id });
          todo.order = j;
          todo.notes = itemData.notes || '';
          if (itemData.qty) todo.itemQuantity = parseFloat(itemData.qty);
          if (itemData.unit) todo.itemUnit = String(itemData.unit);
          await db.todos.put(todo);
          results.push(todo);
        }
      }
    }

    else if (item.type === 'moveTask') {
      const { taskTitle, targetProject, targetPage } = item.data;
      // Find the task by title (case-insensitive, first exact match, then partial)
      const allTodos = await db.todos.listActive();
      const matchTask = allTodos.find(t => t.title.toLowerCase() === taskTitle.toLowerCase())
        || allTodos.find(t => t.title.toLowerCase().includes(taskTitle.toLowerCase()));
      if (matchTask) {
        // Find the target project
        const projects = await db.projects.list();
        const matchProj = projects.find(p => p.name.toLowerCase() === targetProject.toLowerCase());
        if (matchProj) {
          matchTask.projectId = matchProj.id;
          // If target page specified, find it
          if (targetPage) {
            const pages = await db.checklistPages.listByProject(matchProj.id);
            const matchPage = pages.find(p => (p.name || '').toLowerCase() === targetPage.toLowerCase());
            if (matchPage) matchTask.pageId = matchPage.id;
          }
          await db.todos.put(matchTask);
          results.push(matchTask);
        }
      }
    }

    else if (item.type === 'note') {
      if (context.mode === 'project' || context.mode === 'checklist') {
        if (context.project) {
          const note = newProjectNote({ projectId: context.project.id, text: item.data.text });
          await db.projectNotes.put(note);
          results.push(note);
        }
      }
    }
  }

  return results;
}

function applyTodoFields(todo, data) {
  todo.notes = data.notes || '';
  todo.dueDate = data.dueDate || null;
  todo.dueTime = data.dueDate && data.dueTime ? data.dueTime : null;
  if (data.priority) todo.priority = data.priority;
  if (data.protected === true) todo.protected = true;
  if (data.showInInbox === true) todo.showInInbox = true;
  if (data.recurrenceType) {
    todo.recurrenceType = data.recurrenceType;
    if (data.recurrenceType === 'weekly' && data.recurrenceDays) {
      todo.recurrenceDetails = { days: data.recurrenceDays };
    }
  }
  // Transfer checklist qty/unit from AI data
  if (data.qty != null) todo.itemQuantity = parseFloat(data.qty);
  if (data.unit) todo.itemUnit = String(data.unit);
}

async function createSubProjectsRecursive(db, parentProject, subProjects, results) {
  for (const spData of subProjects) {
    const sp = newProject({
      name: spData.name,
      type: spData.type || 'default',
      parentId: parentProject.id
    });
    await db.projects.put(sp);
    results.push(sp);

    if (spData.tasks && spData.tasks.length) {
      for (const taskData of spData.tasks) {
        const todo = newTodo({ title: taskData.title, projectId: parentProject.id });
        applyTodoFields(todo, taskData);
        await db.todos.put(todo);
        results.push(todo);
      }
    }

    if (spData.subProjects && spData.subProjects.length) {
      await createSubProjectsRecursive(db, sp, spData.subProjects, results);
    }
  }
}
