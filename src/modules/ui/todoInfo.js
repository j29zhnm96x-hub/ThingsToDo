import { el } from './dom.js';
import { openModal } from './modal.js';
import { showToast } from './toast.js';
import { t } from '../utils/i18n.js';

const LONG_PRESS_MS = 650;

// Convert plain text into nodes, making URLs clickable (http/https/www/youtu.be)
const URL_PATTERN = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|youtu\.be\/[^\s<>"']+)/gi;

export function linkifyNodes(text) {
  if (!text) return [text];
  const parts = String(text).split(URL_PATTERN);
  const out = [];
  parts.forEach((part, i) => {
    if (i % 2 === 0) { out.push(part); return; }
    // Strip trailing sentence punctuation from the URL, keep it as text after
    const m = part.match(/^(.+?)([.,;:!)\]}"']+)$/);
    const cleaned = m ? m[1] : part;
    if (!cleaned) { out.push(part); return; }
    const href = /^(www\.|youtu\.be\/)/i.test(cleaned) ? 'https://' + cleaned : cleaned;
    out.push(el('a', {
      class: 'todoInfo__link',
      href,
      target: '_blank',
      rel: 'noopener noreferrer',
      onClick: (e) => {
        // Ignore the click if it followed a long-press copy
        const host = e.currentTarget.closest('.todoInfo__title, .todoInfo__notes, .modalFieldText');
        if (host?.dataset?.justCopied) { e.preventDefault(); return; }
        e.stopPropagation();
      }
    }, cleaned));
    if (m && m[2]) out.push(m[2]);
  });
  return out;
}

export function attachLongPressCopy(target, getText) {
  function copyText(text) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
  }

  let timer = null;
  let ready = false;
  let hasTracking = false;
  function start(e) {
    if (e.button > 0) return;
    hasTracking = true;
    ready = false;
    timer = setTimeout(() => {
      timer = null;
      ready = true;
    }, LONG_PRESS_MS);
  }
  function finish() {
    hasTracking = false;
    if (timer) { clearTimeout(timer); timer = null; ready = false; return; }
    if (!ready) return;
    ready = false;
    const text = getText();
    copyText(text);
    showToast(t('textCopied') || 'Copied');
    // Mark parent so a click right after a long-press copy doesn't open a link
    if (target.dataset) {
      target.dataset.justCopied = '1';
      setTimeout(() => { if (target.dataset) delete target.dataset.justCopied; }, 500);
    }
  }
  function cancel() { hasTracking = false; if (timer) { clearTimeout(timer); timer = null; } ready = false; }
  target.addEventListener('pointerdown', start);
  target.addEventListener('pointerup', finish);
  target.addEventListener('pointercancel', cancel);
  target.addEventListener('pointermove', cancel);
  target.addEventListener('contextmenu', (e) => { if (hasTracking || timer || ready) e.preventDefault(); });
}

const PRIORITY_LABELS = {
  P0: 'Highest',
  P1: 'High',
  P2: 'Medium',
  P3: 'Low'
};

const PRIORITY_COLORS = {
  P0: '#ef4444',
  P1: '#f97316',
  P2: '#eab308',
  P3: '#22c55e'
};

function formatDate(isoOrNull) {
  if (!isoOrNull) return null;
  const d = new Date(isoOrNull);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function daysLeft(isoOrNull) {
  if (!isoOrNull) return null;
  const due = new Date(isoOrNull);
  if (Number.isNaN(due.getTime())) return null;
  const now = new Date();
  // Reset time to compare dates only
  due.setHours(0, 0, 0, 0);
  now.setHours(0, 0, 0, 0);
  const diff = Math.ceil((due - now) / (1000 * 60 * 60 * 24));
  return diff;
}

function daysLeftText(isoOrNull) {
  const days = daysLeft(isoOrNull);
  if (days === null) return null;
  // Compact format: "-3d" = overdue, "0d" = today, "5d" = days left
  return `${days}d`;
}

function daysLeftClass(isoOrNull) {
  const days = daysLeft(isoOrNull);
  if (days === null) return '';
  if (days < 0) return 'dueTag--overdue';
  if (days === 0) return 'dueTag--today';
  if (days <= 3) return 'dueTag--soon';
  return '';
}

// Appends the optional due time to an already formatted due text
export function withDueTime(dateText, dueTime) {
  if (!dateText || !dueTime) return dateText;
  return `${dateText} ${dueTime}`;
}

export async function openTodoInfo({ todo, db, modalHost, onEdit }) {
  // Load attachments
  const attachments = await db.attachments.listForTodo(todo.id);
  const objectUrls = [];

  const priorityLabel = PRIORITY_LABELS[todo.priority] || todo.priority;
  const priorityColor = PRIORITY_COLORS[todo.priority] || '#6b7280';

  const dueDateFormatted = withDueTime(formatDate(todo.dueDate), todo.dueTime);
  const daysLeftStr = daysLeftText(todo.dueDate);
  const daysLeftCls = daysLeftClass(todo.dueDate);

  // Title with completion status
  const titleEl = el('div', { class: 'todoInfo__title' },
    todo.completed ? '✓ ' : '',
    ...linkifyNodes(todo.title)
  );
  if (todo.completed) titleEl.style.textDecoration = 'line-through';
  attachLongPressCopy(titleEl, () => [todo.title, todo.notes].filter(Boolean).join('\n\n'));

  // Priority badge
  const priorityEl = el('div', { class: 'todoInfo__row' },
    el('span', { class: 'todoInfo__label' }, 'Priority'),
    el('span', { class: 'todoInfo__value', style: { color: priorityColor, fontWeight: '700' } }, priorityLabel)
  );

  // Due date
  const dueDateEl = dueDateFormatted
    ? el('div', { class: 'todoInfo__row' },
        el('span', { class: 'todoInfo__label' }, 'Due date'),
        el('div', { class: 'todoInfo__value' },
          el('span', {}, dueDateFormatted),
          daysLeftStr ? el('span', { class: `dueTag ${daysLeftCls}` }, daysLeftStr) : null
        )
      )
    : null;

  // Notes
  let notesEl = null;
  if (todo.notes) {
    const notesTextEl = el('div', { class: 'todoInfo__notes' }, ...linkifyNodes(todo.notes));
    attachLongPressCopy(notesTextEl, () => todo.notes || '');
    notesEl = el('div', { class: 'todoInfo__section' },
      el('div', { class: 'todoInfo__label' }, 'Notes'),
      notesTextEl
    );
  }

  // Images
  let imagesEl = null;
  const fullImageUrls = [];
  if (attachments.length > 0) {
    const thumbs = attachments.map((att, index) => {
      const thumbBlob = att.thumb || att.blob;
      const thumbUrl = URL.createObjectURL(thumbBlob);
      objectUrls.push(thumbUrl);

      let fullUrl = thumbUrl;
      if (thumbBlob !== att.blob) {
        fullUrl = URL.createObjectURL(att.blob);
        objectUrls.push(fullUrl);
      }
      fullImageUrls.push(fullUrl);

      return el('div', { 
        class: 'thumb thumb--clickable',
        onClick: () => openImageViewer([...fullImageUrls], index)
      },
        el('img', { src: thumbUrl, alt: att.name || 'Attachment', loading: 'lazy', decoding: 'async' })
      );
    });
    imagesEl = el('div', { class: 'todoInfo__section' },
      el('div', { class: 'todoInfo__label' }, 'Images'),
      el('div', { class: 'thumbGrid' }, ...thumbs)
    );
  }

  function openImageViewer(urls, startIndex) {
    let currentIndex = startIndex;
    let scale = 1;
    let translateX = 0;
    let translateY = 0;
    let lastDistance = 0;
    let lastScale = 1;
    let lastX = 0, lastY = 0;
    let lastTranslateX = 0, lastTranslateY = 0;
    let activePointers = new Map();
    let swipeStartX = 0;
    let swipeStartY = 0;
    let isSwiping = false;

    const img = el('img', { 
      class: 'imageViewer__img', 
      src: urls[currentIndex], 
      alt: 'Image'
    });

    // Counter element (e.g., "1 / 3")
    const counter = el('div', { class: 'imageViewer__counter' }, 
      `${currentIndex + 1} / ${urls.length}`
    );

    function updateImage() {
      img.src = urls[currentIndex];
      counter.textContent = `${currentIndex + 1} / ${urls.length}`;
      // Reset zoom when changing images
      scale = 1;
      translateX = 0;
      translateY = 0;
      updateTransform();
    }

    function nextImage() {
      if (currentIndex < urls.length - 1) {
        currentIndex++;
        updateImage();
      }
    }

    function prevImage() {
      if (currentIndex > 0) {
        currentIndex--;
        updateImage();
      }
    }

    function updateTransform() {
      img.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
    }

    function getDistance(p1, p2) {
      const dx = p1.clientX - p2.clientX;
      const dy = p1.clientY - p2.clientY;
      return Math.sqrt(dx * dx + dy * dy);
    }

    function getCenter(p1, p2) {
      return {
        x: (p1.clientX + p2.clientX) / 2,
        y: (p1.clientY + p2.clientY) / 2
      };
    }

    function handlePointerDown(e) {
      e.preventDefault();
      activePointers.set(e.pointerId, e);
      img.setPointerCapture(e.pointerId);

      if (activePointers.size === 2) {
        const pointers = Array.from(activePointers.values());
        lastDistance = getDistance(pointers[0], pointers[1]);
        lastScale = scale;
        isSwiping = false;
      } else if (activePointers.size === 1) {
        lastX = e.clientX;
        lastY = e.clientY;
        lastTranslateX = translateX;
        lastTranslateY = translateY;
        // Track for swipe when not zoomed
        if (scale === 1 && urls.length > 1) {
          swipeStartX = e.clientX;
          swipeStartY = e.clientY;
          isSwiping = true;
        }
      }
    }

    function handlePointerMove(e) {
      if (!activePointers.has(e.pointerId)) return;
      activePointers.set(e.pointerId, e);

      if (activePointers.size === 2) {
        const pointers = Array.from(activePointers.values());
        const currentDistance = getDistance(pointers[0], pointers[1]);
        
        if (lastDistance > 0) {
          const newScale = Math.min(5, Math.max(1, lastScale * (currentDistance / lastDistance)));
          scale = newScale;
          
          if (scale <= 1) {
            scale = 1;
            translateX = 0;
            translateY = 0;
          }
          updateTransform();
        }
      } else if (activePointers.size === 1) {
        if (scale > 1) {
          // Pan when zoomed
          const dx = e.clientX - lastX;
          const dy = e.clientY - lastY;
          translateX = lastTranslateX + dx;
          translateY = lastTranslateY + dy;
          updateTransform();
        } else if (isSwiping && urls.length > 1) {
          // Preview swipe - show slight horizontal movement
          const dx = e.clientX - swipeStartX;
          img.style.transform = `translateX(${dx * 0.3}px)`;
        }
      }
    }

    function handlePointerUp(e) {
      // Check for swipe before clearing pointers
      if (isSwiping && scale === 1 && activePointers.size === 1 && urls.length > 1) {
        const dx = e.clientX - swipeStartX;
        const dy = e.clientY - swipeStartY;
        const absDx = Math.abs(dx);
        const absDy = Math.abs(dy);
        
        // Horizontal swipe threshold: 50px, and more horizontal than vertical
        if (absDx > 50 && absDx > absDy) {
          if (dx < 0) {
            nextImage();
          } else {
            prevImage();
          }
        } else {
          // Reset position if swipe wasn't far enough
          img.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
        }
        isSwiping = false;
      }

      activePointers.delete(e.pointerId);
      
      // Reset tracking when going from 2 to 1 pointer
      if (activePointers.size === 1) {
        const remaining = Array.from(activePointers.values())[0];
        lastX = remaining.clientX;
        lastY = remaining.clientY;
        lastTranslateX = translateX;
        lastTranslateY = translateY;
      }
      
      lastDistance = 0;
      lastScale = scale;
    }

    // Double tap to zoom
    let lastTap = 0;
    function handleDoubleTap(e) {
      const now = Date.now();
      if (now - lastTap < 300) {
        e.preventDefault();
        if (scale > 1) {
          scale = 1;
          translateX = 0;
          translateY = 0;
        } else {
          scale = 2;
        }
        updateTransform();
      }
      lastTap = now;
    }

    // Pointer events on image
    img.addEventListener('pointerdown', handlePointerDown);
    img.addEventListener('pointermove', handlePointerMove);
    img.addEventListener('pointerup', handlePointerUp);
    img.addEventListener('pointercancel', handlePointerUp);
    img.addEventListener('click', handleDoubleTap);

    const closeBtn = el('button', { 
      class: 'imageViewer__close', 
      type: 'button',
      'aria-label': 'Close'
    }, '×');

    const overlay = el('div', { class: 'imageViewer' },
      closeBtn,
      urls.length > 1 ? counter : null,
      img
    );

    function closeViewer() {
      overlay.remove();
    }

    // Close button
    closeBtn.addEventListener('pointerup', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeViewer();
    });

    // Close on tap outside when not zoomed
    overlay.addEventListener('pointerup', (e) => {
      if (e.target === overlay && scale === 1) closeViewer();
    });

    const existing = document.querySelector('.imageViewer');
    if (existing) existing.remove();
    document.body.appendChild(overlay);
  }

  // Status
  const statusEl = el('div', { class: 'todoInfo__row' },
    el('span', { class: 'todoInfo__label' }, 'Status'),
    el('span', { class: 'todoInfo__value' }, todo.completed ? 'Completed' : 'Active')
  );

  const content = el('div', { class: 'stack' },
    titleEl,
    el('div', { class: 'hr' }),
    priorityEl,
    statusEl,
    dueDateEl,
    notesEl,
    imagesEl
  );

  openModal(modalHost, {
    title: 'Todo Details',
    content,
    actions: [
      { label: 'Edit', class: 'btn', onClick: () => { onEdit?.(todo); return true; } },
      { label: 'Close', class: 'btn btn--primary', onClick: () => true }
    ],
    onClose: () => {
      // Revoke object URLs
      for (const u of objectUrls) URL.revokeObjectURL(u);
    }
  });
}

// Export helper for use in todoList
export { daysLeftText, daysLeftClass, daysLeft };
