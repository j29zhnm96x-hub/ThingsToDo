import { el, humanDue } from './dom.js';
import { compareTodos } from '../logic/sorting.js';
import { daysLeftText, daysLeftClass, daysLeft, withDueTime } from './todoInfo.js';
import { hapticLight, hapticSelection } from './haptic.js';
import { t } from '../utils/i18n.js';
import { burstFromElement } from './confetti.js';

const PRIORITY_LABEL_KEYS = { URGENT: 'urgent', P0: 'highest', P1: 'high', P2: 'medium', P3: 'low' };
const PRIORITY_ORDER = ['URGENT', 'P0', 'P1', 'P2', 'P3'];

export function renderTodoList({
  todos,
  projectsById,
  onToggleCompleted,
  onEdit,
  onMove,
  onArchive,
  onRestore,
  onDelete,
  onMenu,
  onLinkToggle,
  onReorder,
  onTap,
  mode, // 'active' | 'archive'
  groupByPriority, // optional: group active tasks by priority
  collapsedPriorities, // optional: { URGENT: true, ... }
  onGroupToggle, // optional: (priority) => void
  scrollLongTitles = false,
  scrollSpeed = 0
}) {
  const list = el('div', { class: 'list' });

  // Separate active and recently completed todos
  const activeTodos = todos.filter(todo => !todo.completed);
  const completedTodos = todos.filter(todo => todo.completed);
  
  // Sort each group
  const sortedActive = [...activeTodos].sort(compareTodos);
  const sortedCompleted = [...completedTodos].sort((a, b) => {
    // Sort by completedAt descending (most recently completed first)
    const aTime = a.completedAt ? new Date(a.completedAt).getTime() : 0;
    const bTime = b.completedAt ? new Date(b.completedAt).getTime() : 0;
    return bTime - aTime;
  });

  function renderCard(todo) {
    const due = humanDue(todo.dueDate);
    const daysLeft = daysLeftText(todo.dueDate);
    const daysLeftCls = daysLeftClass(todo.dueDate);

    const dueTagInline = (!todo.completed && (due || daysLeft) && daysLeft)
      ? el('span', { class: `dueTag ${daysLeftCls} todo__dueInline` }, withDueTime(daysLeft, todo.dueTime))
      : null;

    const menuBtn = el('button', {
      type: 'button',
      class: 'iconBtn todo__menuBtn',
      'aria-label': 'Menu',
      onClick: (e) => {
        e.stopPropagation();
        hapticLight();
        onMenu?.(todo, { onEdit, onMove, onArchive, onRestore, onDelete, onLinkToggle, mode });
      }
    }, '⋯');

    const titleArea = el('div', {
      class: 'todo__titleArea',
      onClick: () => {
        hapticLight();
        onTap?.(todo);
      }
    },
      el('div', { class: todo.completed ? 'todo__title todo__title--done' : 'todo__title' }, todo.title)
    );

    const noteIcon = todo.notes ? el('span', { class: 'todo__noteIcon', 'aria-label': 'Has notes' }, '✏️') : null;
    const protectedIcon = todo.protected ? el('span', { class: 'icon-protected', 'aria-label': 'Protected' }, '🔒') : null;
    
    // Recurring icon if this is a recurring task
    const recurringIcon = todo.recurrenceType ? el('span', { 
      class: 'icon-recurring', 
      'aria-label': t('recurring') || 'Recurring',
      title: t('recurring') || 'Recurring'
    }, '↻') : null;
    
    // Link icon if showInInbox is true or isVirtualLink
    const linkIcon = (todo.showInInbox || todo.isVirtualLink) ? el('span', { 
      class: 'icon-protected', // Re-using protected style for size/margin
      style: { opacity: 0.6 },
      'aria-label': 'Linked to Inbox' 
    }, '🔗') : null;

    // Due date row removed (days-left pill is inline next to menu)
    const row2 = null;

    // Checkbox with checkmark span for iOS compatibility
    const checkbox = el('label', { class: 'todo__checkWrap' },
      el('input', {
        type: 'checkbox',
        class: 'todo__check',
        'aria-label': `Mark ${todo.title} completed`,
        checked: todo.completed ? 'checked' : null,
        disabled: mode === 'archive' ? 'disabled' : null,
        onChange: (e) => {
          e.stopPropagation();
          hapticSelection();
          const card = e.target.closest('.todo');
          const nextState = e.target.checked;

          // Immediately persist completion without animation.
          if (nextState && mode !== 'archive') {
            burstFromElement(e.target);
            onToggleCompleted?.(todo, true);
            return;
          }

          onToggleCompleted?.(todo, nextState);
        }
      }),
      el('span', { class: 'todo__checkIcon' }, '✓')
    );

    const item = el('div', {
      class: 'todo',
      dataset: { todoId: todo.id, priority: todo.priority, projectId: todo.projectId ?? '', completed: todo.completed ? 'true' : 'false' },
      'aria-label': todo.title
    },
    el('div', { class: 'todo__row1' },
      checkbox,
      titleArea,
      el('div', { class: 'todo__icons' },
        dueTagInline,
        recurringIcon,
        noteIcon,
        protectedIcon,
        linkIcon,
        menuBtn
      )
    ),
    row2);

    return item;
  }

  // Render active todos (possibly grouped by priority)
  if (groupByPriority && mode !== 'archive') {
    // Only priorities with 2+ tasks get a collapsible group header
    const multiPriorities = new Set();
    for (const p of PRIORITY_ORDER) {
      const count = sortedActive.filter(t => t.priority === p).length;
      if (count >= 2) multiPriorities.add(p);
    }

    for (const p of PRIORITY_ORDER) {
      const groupTodos = sortedActive.filter(t => t.priority === p);
      if (groupTodos.length === 0) continue;

      if (multiPriorities.has(p)) {
        const isCollapsed = collapsedPriorities?.[p] === true;
        const labelKey = PRIORITY_LABEL_KEYS[p] || 'medium';
        const label = t(labelKey) || labelKey;

        // Check if any task in this group is due today
        const hasToday = groupTodos.some(t => daysLeft(t.dueDate) === 0);
        const colorClass = 'priority-pill--' + p.toLowerCase();
        const todayClass = (hasToday && isCollapsed) ? ' priority-pill--has-today' : '';
        const pill = el('button', {
          type: 'button',
          class: 'priority-pill ' + colorClass + todayClass + (isCollapsed ? ' priority-pill--collapsed' : ''),
          'aria-label': label + (isCollapsed ? ' (collapsed)' : ''),
          onClick: () => { onGroupToggle?.(p); }
        },
          el('span', { class: 'priority-pill__arrow' }, isCollapsed ? '▶' : '▼'),
          el('span', { class: 'priority-pill__label' }, label),
          el('span', { class: 'priority-pill__count' }, String(groupTodos.length))
        );

        list.appendChild(el('div', { class: 'priority-group-header' }, pill));

        for (const todo of groupTodos) {
          const card = renderCard(todo);
          if (isCollapsed) card.style.display = 'none';
          card.dataset.priorityGroup = p;
          list.appendChild(card);
        }
      } else {
        for (const todo of groupTodos) {
          list.appendChild(renderCard(todo));
        }
      }
    }
  } else {
    for (const todo of sortedActive) {
      list.appendChild(renderCard(todo));
    }
  }

  // Add divider and completed section if there are completed todos
  if (sortedCompleted.length > 0 && mode !== 'archive') {
    let isCollapsed = localStorage.getItem('completed-collapsed') === 'true';
    
    const dividerText = el('button', { 
      type: 'button',
      class: 'todo-divider__text',
      onClick: () => {
        hapticLight();
        isCollapsed = !isCollapsed;
        localStorage.setItem('completed-collapsed', isCollapsed.toString());
        
        const stack = list.querySelector('.completedStack');
        const cards = list.querySelectorAll('.todo--completed-item');
        
        if (!isCollapsed) {
          // Expand
          if (stack) stack.style.display = 'none';
          cards.forEach(c => c.style.display = 'grid');
        } else {
          // Collapse
          if (stack) stack.style.display = 'flex';
          cards.forEach(c => c.style.display = 'none');
        }
      }
    }, t('completed'));

    const divider = el('div', { class: 'todo-divider' }, dividerText);
    list.appendChild(divider);

    // Stack representation (green lines)
    const stack = el('div', { 
      class: 'completedStack', 
      style: { display: isCollapsed ? 'flex' : 'none' } 
    });
    // Limit lines to avoid huge stacks
    const lineCount = Math.min(sortedCompleted.length, 20); 
    for (let i = 0; i < lineCount; i++) {
      stack.appendChild(el('div', { class: 'completedStack__line' }));
    }
    list.appendChild(stack);

    for (const todo of sortedCompleted) {
      const card = renderCard(todo);
      card.classList.add('todo--completed-item');
      if (isCollapsed) card.style.display = 'none';
      list.appendChild(card);
    }
  } else if (mode === 'archive') {
    // Archive mode - render completed in normal order
    // Handled by parent caller usually, but if called directly:
    for (const todo of sortedCompleted) {
      list.appendChild(renderCard(todo));
    }
  }

  // Touch-friendly drag reordering (within same priority bucket).
  // We keep existing sorting rules: priority groups remain fixed.
  if (typeof onReorder === 'function') {
    let pointerId = null;
    let dragged = null;
    let placeholder = null;
    let started = false;
    let startY = 0;
    let offsetY = 0;
    let rect = null;
    let downTime = 0;
    let scrollBaseline = 0;
    const appEl = typeof document !== 'undefined' ? document.getElementById('app') : null;
    let prevTouchAction = '';

    const threshold = 6;

    const isInteractive = (node) => !!node.closest('button, input, a, select, textarea');
    const cardFromEvent = (e) => e.target.closest('.todo');

    function cleanup() {
      if (dragged) {
        dragged.classList.remove('todo--dragging');
        dragged.style.left = '';
        dragged.style.top = '';
        dragged.style.width = '';
      }
      if (placeholder && placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);

      // Restore scrolling behavior
      document.body.classList.remove('dragging-reorder');
      list.style.touchAction = prevTouchAction;

      pointerId = null;
      dragged = null;
      placeholder = null;
      started = false;
      rect = null;
    }

    function cardsInPriority(priority) {
      return Array.from(list.querySelectorAll(`.todo[data-priority="${priority}"]:not([style*="display: none"])`));
    }

    async function finalize(priority, projectIdOrNull) {
      const ids = cardsInPriority(priority).map((n) => n.dataset.todoId);
      await onReorder({ priority, projectId: projectIdOrNull, orderedIds: ids });
    }

    list.addEventListener('pointerdown', (e) => {
      if (pointerId != null) return;
      const card = cardFromEvent(e);
      if (!card) return;
      if (isInteractive(e.target)) return;

      pointerId = e.pointerId;
      dragged = card;
      startY = e.clientY;
      rect = dragged.getBoundingClientRect();
      offsetY = e.clientY - rect.top;
      downTime = Date.now();
      scrollBaseline = appEl ? appEl.scrollTop : (document.scrollingElement?.scrollTop || 0);
    });

    list.addEventListener('pointermove', (e) => {
      if (pointerId == null || e.pointerId !== pointerId || !dragged) return;

      const dy = e.clientY - startY;
      if (!started) {
        // If the app scroller moved, treat this as a scroll, not a drag.
        const currentScroll = appEl ? appEl.scrollTop : (document.scrollingElement?.scrollTop || 0);
        if (Math.abs(currentScroll - scrollBaseline) > 3) return;

        // Require a brief hold to start drag to avoid accidental drags during scroll.
        const HOLD_MS = 120;
        if (Date.now() - downTime < HOLD_MS) return;

        if (Math.abs(dy) < threshold) return;
      }

      if (!started) {
        started = true;
        try { dragged.setPointerCapture(pointerId); } catch { /* ignore */ }

        // Prevent the browser from treating this as a scroll gesture while dragging.
        prevTouchAction = list.style.touchAction || '';
        list.style.touchAction = 'none';
        document.body.classList.add('dragging-reorder');

        placeholder = el('div', { class: 'todo todo--placeholder' });
        placeholder.style.height = `${rect.height}px`;
        dragged.parentNode.insertBefore(placeholder, dragged.nextSibling);

        dragged.classList.add('todo--dragging');
        dragged.style.width = `${rect.width}px`;
        dragged.style.left = `${rect.left}px`;
        dragged.style.top = `${rect.top}px`;
      }

      e.preventDefault();

      dragged.style.top = `${e.clientY - offsetY}px`;

      const priority = dragged.dataset.priority;
      const group = cardsInPriority(priority).filter((n) => n !== dragged);
      if (!group.length) return;

      // Clamp placeholder movement to this priority group.
      const y = e.clientY;
      let inserted = false;
      for (const card of group) {
        const r = card.getBoundingClientRect();
        const mid = r.top + r.height / 2;
        if (y < mid) {
          if (placeholder !== card.previousSibling) {
            list.insertBefore(placeholder, card);
          }
          inserted = true;
          break;
        }
      }
      if (!inserted) {
        const last = group[group.length - 1];
        if (last && last.nextSibling !== placeholder) {
          list.insertBefore(placeholder, last.nextSibling);
        }
      }
    }, { passive: false });

    list.addEventListener('pointerup', async (e) => {
      if (pointerId == null || e.pointerId !== pointerId || !dragged) return;

      const priority = dragged.dataset.priority;
      const projectIdRaw = dragged.dataset.projectId;
      const projectIdOrNull = projectIdRaw === '' ? null : projectIdRaw;
      const wasStarted = started;

      if (started && placeholder) {
        list.insertBefore(dragged, placeholder);
      }

      cleanup();

      // Persist ordering after the DOM is settled.
      if (wasStarted) {
        await finalize(priority, projectIdOrNull);
      }
    });

    list.addEventListener('pointercancel', (e) => {
      if (pointerId == null || e.pointerId !== pointerId) return;
      // Put it back where it started.
      if (started && placeholder && dragged) {
        list.insertBefore(dragged, placeholder);
      }
      cleanup();
    });
  }

  // Apply CSS-based scroll animation to overflowing titles (no JS animation loop)
  if (scrollLongTitles) {
    function startScroll(el, dist) {
      delete el.dataset.scrollStop;
      el._scrollDist = dist;
      const PAUSE_START = 3500;
      const speedPx = 60 + scrollSpeed * 15; // -2→30, -1→45, 0→60, 1→75, 2→90
      const SCROLL_BASE = dist / speedPx * 1000;
      const SCROLL_TIME = Math.max(1000, SCROLL_BASE);
      const PAUSE_END = 1000;
      const SCROLL_BACK = 500;
      const TOTAL = PAUSE_START + SCROLL_TIME + PAUSE_END + SCROLL_BACK;
      el._scrollStart = 0;
      function frame(time) {
        if (el.dataset.scrollStop === 'true') { requestAnimationFrame(frame); return; }
        if (!el._scrollStart) el._scrollStart = time;
        const t = (time - el._scrollStart) % TOTAL;
        if (t < PAUSE_START) {
          el.style.textIndent = '0';
        } else if (t < PAUSE_START + SCROLL_TIME) {
          const p = (t - PAUSE_START) / SCROLL_TIME;
          el.style.textIndent = `-${dist * p}px`;
        } else if (t < PAUSE_START + SCROLL_TIME + PAUSE_END) {
          el.style.textIndent = `-${dist}px`;
        } else {
          const p = (t - PAUSE_START - SCROLL_TIME - PAUSE_END) / SCROLL_BACK;
          el.style.textIndent = `-${dist * (1 - p)}px`;
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }

    // Use rAF just once to measure after DOM is laid out, not for animation
    requestAnimationFrame(() => {
      try {
        const titleEls = list.querySelectorAll('.todo__title');
        titleEls.forEach(el => {
          const card = el.closest('.todo');
          if (card?.dataset?.projectType === 'checklist') return;
          // Skip completed items
          if (card?.classList.contains('todo--completed-item')) return;
          if (el.scrollWidth > el.clientWidth) {
            const dist = el.scrollWidth - el.clientWidth + 40;
            el.classList.add('title-scroll');
            startScroll(el, dist);
          }
        });
      } catch (e) { /* non-critical */ }
    });
  }

  return list;
}
