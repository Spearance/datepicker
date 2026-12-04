const DEFAULT_CONFIG = {
  showMonth: true,
  showYear: true,
  allowManualInput: true,
  minDate: null,
  maxDate: null,
  defaultDate: null,
  onChange: null,
  onDateChange: null,
  locale: 'ru-RU',
  firstDayOfWeek: 1,
};

const MONTH_NAMES = ['Январь','Февраль','Март','Апрель','Май','Июнь', 'Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];

const MONTH_NAMES_GENITIVE = ['января','февраля','марта','апреля','мая','июня', 'июля','августа','сентября','октября','ноября','декабря'];

const WEEKDAY_SHORT = ['Вс','Пн','Вт','Ср','Чт','Пт','Сб'];

const CALENDAR_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`;

export default class DatePicker {
  #input;
  #wrapper;
  #calendar = null;
  #calendarId;
  #triggerBtn;
  #hiddenInput;
  #config;
  #currentView;
  #selectedDate;
  #isOpen = false;
  #isDestroyed = false;
  #justOpened = false;
  #today;
  #minDateObj = null;
  #maxDateObj = null;
  #monthSelect;
  #observer;
  #yearSelect;
  #dayGrid;
  #focusTrapFirst = null;
  #focusTrapLast = null;
  #onDocClickBound;
  #onDocKeyBound;
  #onRepositionBound;
  #lastFiredISO = null;
  #clippingAncestors = [];
  #onBeforeInputBound = null;

  static #instances = new Set();
  static #cleanupObserver = null;
  static #cleanupScheduled = false;

  constructor(inputElement, userConfig = {}) {
    if (!(inputElement instanceof HTMLInputElement)) {
      throw new TypeError('DatePicker: ожидается HTMLInputElement');
    }

    this.#input = inputElement;
    this.#config = { ...DEFAULT_CONFIG, ...userConfig };
    this.#today = this.#stripTime(new Date());
    this.#currentView = new Date(this.#today);
    this.#selectedDate = null;
    this.#calendarId = this.#genId('calendar');

    this.#parseMinMaxDates();
    this.#init();
    DatePicker.#instances.add(this);
    DatePicker.#ensureCleanupObserver();
  }

  get hiddenInput() { return this.#hiddenInput; }

  open() {
    if (this.#isDestroyed) return;
    if (!this.#input.isConnected) { this.destroy(); return; }
    if (this.#input.disabled) return;
    if (this.#input.readOnly) return;
    if (this.#isOpen) return;

    this.#isOpen = true;
    this.#justOpened = true;

    this.#mountCalendar();
    this.#calendar.hidden = false;
    this.#renderCalendar();
    this.#positionCalendar();
    this.#calendar.classList.add('is-open');
    this.#triggerBtn.setAttribute('aria-expanded', 'true');

    this.#cacheClippingAncestors();
    this.#bindDocEvents();
    this.#focusFirstDay();

    setTimeout(() => { this.#justOpened = false; }, 0);
  }

  close() {
    if (!this.#isOpen) return;
    this.#isOpen = false;
    this.#calendar.classList.remove('is-open');
    this.#calendar.hidden = true;
    this.#triggerBtn.setAttribute('aria-expanded', 'false');
    this.#unbindDocEvents();
    this.#unmountCalendar();
    this.#clippingAncestors = [];
  }

  toggle() { this.#isOpen ? this.close() : this.open(); }

  getValue() { return this.#hiddenInput ? this.#hiddenInput.value : ''; }

  getDate() { return this.#selectedDate ? new Date(this.#selectedDate) : null; }

  setDate(date) {
    if (this.#isDestroyed) return;
    const d = this.#normalizeDate(date);
    if (!d) { this.#clear(); return; }
    if (this.#isOutOfRange(d)) return;
    this.#selectedDate = d;
    this.#syncInputs();
    this.#currentView = new Date(d);
    if (this.#isOpen) this.#renderCalendar();
  }

  destroy() {
    if (this.#isDestroyed) return;
    this.#isDestroyed = true;

    this.close();
    this.#observer?.disconnect();

    if (this.#onBeforeInputBound) {
      this.#input.removeEventListener('beforeinput', this.#onBeforeInputBound);
      this.#onBeforeInputBound = null;
    }

    if (this.#calendar) {
      this.#calendar.remove();
      this.#calendar = null;
    }
    this.#focusTrapFirst = null;
    this.#focusTrapLast = null;

    if (this.#wrapper) {
      if (this.#wrapper.isConnected && this.#wrapper.parentNode) {
        this.#wrapper.parentNode.insertBefore(this.#input, this.#wrapper);
      }
      this.#wrapper.remove();
    }

    this.#input.classList.remove('ui-date--initialized', 'ui-date--picker-only');
    this.#input.removeAttribute('data-ui-date');
    DatePicker.#instances.delete(this);

    if (DatePicker.#instances.size === 0 && DatePicker.#cleanupObserver) {
      DatePicker.#cleanupObserver.disconnect();
      DatePicker.#cleanupObserver = null;
    }
  }

  #init() {
    if (this.#input.classList.contains('ui-date--initialized')) return;

    this.#input.classList.add('ui-date--initialized');
    this.#input.setAttribute('data-ui-date', '');
    this.#input.setAttribute('autocomplete', 'off');

    this.#buildDOM();
    this.#parseInitialValue();

    if (!this.#config.allowManualInput) {
      this.#input.classList.add('ui-date--picker-only');
      this.#input.style.caretColor = 'transparent';
      this.#onBeforeInputBound = (e) => e.preventDefault();
      this.#input.addEventListener('beforeinput', this.#onBeforeInputBound);
    }

    this.#bindEvents();
  }

  #buildDOM() {
    this.#wrapper = document.createElement('div');
    this.#wrapper.className = 'ui-date-wrapper';

    this.#hiddenInput = document.createElement('input');
    this.#hiddenInput.type = 'hidden';
    this.#hiddenInput.name = this.#input.name;
    this.#input.removeAttribute('name');

    this.#triggerBtn = document.createElement('button');
    this.#triggerBtn.type = 'button';
    this.#triggerBtn.className = 'ui-date-trigger';
    this.#triggerBtn.setAttribute('aria-label', 'Открыть календарь');
    this.#triggerBtn.setAttribute('aria-expanded', 'false');
    this.#triggerBtn.setAttribute('aria-controls', this.#calendarId);
    this.#triggerBtn.setAttribute('tabindex', '-1');
    this.#triggerBtn.innerHTML = CALENDAR_ICON;

    this.#input.parentNode.insertBefore(this.#wrapper, this.#input);
    this.#wrapper.append(this.#input, this.#hiddenInput, this.#triggerBtn);
  }

  #ensureCalendar() {
    if (this.#calendar) return;

    this.#calendar = document.createElement('div');
    this.#calendar.id = this.#calendarId;
    this.#calendar.className = 'ui-date-calendar';
    this.#calendar.setAttribute('role', 'dialog');
    this.#calendar.setAttribute('aria-modal', 'true');
    this.#calendar.setAttribute('aria-label', 'Выбор даты');
    this.#calendar.hidden = true;

    this.#focusTrapFirst = document.createElement('span');
    this.#focusTrapFirst.tabIndex = 0;
    this.#focusTrapFirst.className = 'ui-date-focus-trap';
    this.#focusTrapFirst.setAttribute('aria-hidden', 'true');
    this.#focusTrapFirst.addEventListener('focus', () => this.#focusLastFocusable());

    this.#focusTrapLast = document.createElement('span');
    this.#focusTrapLast.tabIndex = 0;
    this.#focusTrapLast.className = 'ui-date-focus-trap';
    this.#focusTrapLast.setAttribute('aria-hidden', 'true');
    this.#focusTrapLast.addEventListener('focus', () => this.#focusFirstDay());
  }

  #mountCalendar() {
    this.#ensureCalendar();
    if (!this.#calendar.isConnected) {
      document.body.appendChild(this.#calendar);
    }
  }

  #unmountCalendar() {
    if (this.#calendar?.isConnected) {
      this.#calendar.remove();
    }
  }

  #parseMinMaxDates() {
    this.#minDateObj = this.#resolveDateOption(this.#config.minDate);
    this.#maxDateObj = this.#resolveDateOption(this.#config.maxDate);
  }

  #resolveDateOption(val) {
    if (val instanceof Date) return this.#stripTime(val);
    if (typeof val !== 'string') return null;

    const trimmed = val.trim();
    const m = trimmed.match(/^([+-])(\d+)$/);
    if (m) {
      const d = new Date(this.#today);
      d.setDate(d.getDate() + (m[1] === '+' ? 1 : -1) * parseInt(m[2], 10));
      return this.#stripTime(d);
    }

    const parsed = this.#parseDateString(trimmed);
    return parsed ? this.#stripTime(parsed) : null;
  }

  #parseInitialValue() {
    const val = this.#input.value.trim();
    if (val) {
      const d = this.#parseDisplayDate(val);
      if (d && !this.#isOutOfRange(d)) {
        this.#selectedDate = d;
        this.#currentView = new Date(d);
        this.#syncInputs(false);
      }
    } else if (this.#config.defaultDate) {
      const d = this.#normalizeDate(this.#config.defaultDate);
      if (d && !this.#isOutOfRange(d)) {
        this.#selectedDate = d;
        this.#currentView = new Date(d);
        this.#syncInputs(false);
      }
    }
  }

  #renderCalendar() {
    const year = this.#currentView.getFullYear();
    const month = this.#currentView.getMonth();

    const header = this.#buildHeader(year, month);
    const weekdays = this.#buildWeekdays();
    const days = this.#buildDays(year, month);

    this.#calendar.innerHTML = '';
    this.#calendar.append(this.#focusTrapFirst, header, weekdays, days, this.#focusTrapLast);
  }

  #buildHeader(year, month) {
    const header = document.createElement('div');
    header.className = 'ui-date-header';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'ui-date-nav ui-date-nav--prev';
    prevBtn.setAttribute('aria-label', 'Предыдущий месяц');
    prevBtn.innerHTML = '‹';
    prevBtn.disabled = this.#isPrevDisabled(year, month);

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'ui-date-nav ui-date-nav--next';
    nextBtn.setAttribute('aria-label', 'Следующий месяц');
    nextBtn.innerHTML = '›';
    nextBtn.disabled = this.#isNextDisabled(year, month);

    this.#monthSelect = document.createElement('select');
    this.#monthSelect.className = 'ui-date-month';
    this.#monthSelect.setAttribute('aria-label', 'Месяц');
    MONTH_NAMES.forEach((name, i) => {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = name;
      if (i === month) opt.selected = true;
      this.#monthSelect.appendChild(opt);
    });
    if (!this.#config.showMonth) this.#monthSelect.style.display = 'none';

    this.#yearSelect = document.createElement('select');
    this.#yearSelect.className = 'ui-date-year';
    this.#yearSelect.setAttribute('aria-label', 'Год');
    const yearRange = this.#getYearRange();
    for (let y = yearRange.min; y <= yearRange.max; y++) {
      const opt = document.createElement('option');
      opt.value = y;
      opt.textContent = y;
      if (y === year) opt.selected = true;
      this.#yearSelect.appendChild(opt);
    }
    if (!this.#config.showYear) this.#yearSelect.style.display = 'none';

    prevBtn.addEventListener('click', () => this.#shiftMonth(-1));
    nextBtn.addEventListener('click', () => this.#shiftMonth(1));

		this.#monthSelect.addEventListener('change', (e) => {
			this.#currentView.setMonth(parseInt(e.target.value, 10));
			this.#renderCalendar();
			this.#positionCalendar();
			this.#focusFirstDay();
		});
		this.#yearSelect.addEventListener('change', (e) => {
			this.#currentView.setFullYear(parseInt(e.target.value, 10));
			this.#renderCalendar();
			this.#positionCalendar();
			this.#focusFirstDay();
		});

    const title = document.createElement('div');
    title.className = 'ui-date-title';
    title.append(this.#monthSelect, this.#yearSelect);

    header.append(prevBtn, title, nextBtn);
    return header;
  }

  #buildWeekdays() {
    const row = document.createElement('div');
    row.className = 'ui-date-weekdays';
    const order = this.#getWeekdayOrder();
    order.forEach(i => {
      const cell = document.createElement('span');
      cell.textContent = WEEKDAY_SHORT[i];
      cell.className = i === 0 || i === 6 ? 'ui-date-weekend' : '';
      row.appendChild(cell);
    });
    return row;
  }

  #buildDays(year, month) {
    this.#dayGrid = document.createElement('div');
    this.#dayGrid.className = 'ui-date-days';
    this.#dayGrid.setAttribute('role', 'grid');

    const firstDayOfMonth = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    let startOffset = firstDayOfMonth.getDay() - this.#config.firstDayOfWeek;
    if (startOffset < 0) startOffset += 7;

    for (let i = 0; i < startOffset; i++) {
      const empty = document.createElement('span');
      empty.className = 'ui-date-day ui-date-day--empty';
      empty.setAttribute('aria-hidden', 'true');
      this.#dayGrid.appendChild(empty);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const date = new Date(year, month, day);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ui-date-day';
      btn.textContent = day;
      btn.setAttribute('data-date', this.#formatISO(date));

      const isSelected = this.#selectedDate && this.#isSameDay(date, this.#selectedDate);
      const isToday = this.#isSameDay(date, this.#today);
      const isDisabled = this.#isOutOfRange(date);

      if (isSelected) {
        btn.classList.add('is-selected');
        btn.setAttribute('aria-selected', 'true');
      }
      if (isToday) btn.classList.add('is-today');
      if (isDisabled) {
        btn.classList.add('is-disabled');
        btn.disabled = true;
      }

      const label = `${day} ${MONTH_NAMES_GENITIVE[month]} ${year}`;
      btn.setAttribute('aria-label', label);

      if (!isDisabled) {
        btn.addEventListener('click', () => this.#selectDate(date));
      }

      this.#dayGrid.appendChild(btn);
    }

    return this.#dayGrid;
  }

  #fireOnDateChange(date) {
    if (typeof this.#config.onDateChange !== 'function') return;
    if (!date) return;
    const iso = this.#formatISO(date);
    if (this.#lastFiredISO === iso) return;
    this.#lastFiredISO = iso;
    this.#config.onDateChange(iso, new Date(date), this.#hiddenInput);
  }

  #selectDate(date) {
    this.#selectedDate = new Date(date);
    this.#syncInputs();
    this.#fireOnDateChange(this.#selectedDate);
    this.close();
    this.#input.focus();
    if (typeof this.#config.onChange === 'function') {
      this.#config.onChange(this.#hiddenInput.value, new Date(this.#selectedDate));
    }
  }

  #clear() {
    this.#selectedDate = null;
    this.#input.value = '';
    this.#hiddenInput.value = '';
    this.#lastFiredISO = null;
  }

  #syncInputs(fire = true) {
    if (!this.#selectedDate) return;
    this.#input.value = this.#formatDisplay(this.#selectedDate);
    this.#hiddenInput.value = this.#formatISO(this.#selectedDate);
    if (fire && typeof this.#config.onChange === 'function') {
      this.#config.onChange(this.#hiddenInput.value, new Date(this.#selectedDate));
    }
  }

	#shiftMonth(delta) {
		this.#currentView.setMonth(this.#currentView.getMonth() + delta);
		this.#renderCalendar();
		this.#positionCalendar();
		this.#focusFirstDay();
	}

  #isPrevDisabled(year, month) {
    if (!this.#minDateObj) return false;
    const test = new Date(year, month - 1, 1);
    const lastDayPrev = new Date(test.getFullYear(), test.getMonth() + 1, 0);
    return lastDayPrev < this.#minDateObj;
  }

  #isNextDisabled(year, month) {
    if (!this.#maxDateObj) return false;
    const test = new Date(year, month + 1, 1);
    return test > this.#maxDateObj;
  }

  #getYearRange() {
    const current = this.#currentView.getFullYear();
    let min = current - 50;
    let max = current + 50;
    if (this.#minDateObj) min = Math.max(min, this.#minDateObj.getFullYear());
    if (this.#maxDateObj) max = Math.min(max, this.#maxDateObj.getFullYear());
    return { min, max };
  }

  #isOutOfRange(date) {
    if (this.#minDateObj && date < this.#minDateObj) return true;
    if (this.#maxDateObj && date > this.#maxDateObj) return true;
    return false;
  }

  #isSameDay(a, b) {
    return a.getFullYear() === b.getFullYear() &&
           a.getMonth() === b.getMonth() &&
           a.getDate() === b.getDate();
  }

  #stripTime(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  #normalizeDate(val) {
    if (val instanceof Date) return this.#stripTime(val);
    if (typeof val === 'string') return this.#parseDisplayDate(val) || this.#parseDateString(val);
    return null;
  }

  #parseDisplayDate(str) {
    const m = str.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    if (!m) return null;
    const d = new Date(parseInt(m[3], 10), parseInt(m[2], 10) - 1, parseInt(m[1], 10));
    return isNaN(d.getTime()) ? null : this.#stripTime(d);
  }

  #parseDateString(str) {
    const m = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const d = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
    return isNaN(d.getTime()) ? null : this.#stripTime(d);
  }

  #formatDisplay(d) {
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}.${mm}.${yyyy}`;
  }

  #formatISO(d) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  #getWeekdayOrder() {
    const order = [];
    for (let i = 0; i < 7; i++) order.push((this.#config.firstDayOfWeek + i) % 7);
    return order;
  }

  #bindEvents() {
    this.#triggerBtn.addEventListener('click', (e) => {
      e.preventDefault();
      this.toggle();
    });

    this.#input.addEventListener('keydown', (e) => this.#onInputKey(e));

    if (this.#config.allowManualInput) {
      this.#input.addEventListener('input', (e) => this.#onManualInput(e));
      this.#input.addEventListener('blur', () => this.#onBlur());
    } else {
      this.#input.addEventListener('click', () => this.open());
    }

    this.#observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.attributeName === 'disabled') {
          this.#wrapper.classList.toggle('is-disabled', this.#input.disabled);
          if (this.#input.disabled) this.close();
        }
        if (m.attributeName === 'readonly') {
          this.#wrapper.classList.toggle('is-readonly', this.#input.readOnly);
          if (this.#input.readOnly) this.close();
        }
      }
    });
    this.#observer.observe(this.#input, { attributes: true });

    this.#wrapper.classList.toggle('is-disabled', this.#input.disabled);
    this.#wrapper.classList.toggle('is-readonly', this.#input.readOnly);
    this.#wrapper.classList.toggle('is-picker-only', !this.#config.allowManualInput);
  }

  #onManualInput(e) {
    let val = e.target.value.replace(/[^\d.]/g, '');
    if (val.length === 2 || val.length === 5) {
      if (e.inputType !== 'deleteContentBackward' && !val.endsWith('.')) {
        val += '.';
      }
    }
    if (val.length > 10) val = val.slice(0, 10);
    e.target.value = val;

    const d = this.#parseDisplayDate(val);
    if (d && !this.#isOutOfRange(d)) {
      this.#selectedDate = d;
      this.#hiddenInput.value = this.#formatISO(d);
      this.#currentView = new Date(d);
      if (val.length === 10) this.#fireOnDateChange(d);
    } else if (val.length === 10) {
      this.#input.classList.add('ui-date--invalid');
    } else {
      this.#input.classList.remove('ui-date--invalid');
    }
  }

  #onBlur() {
    if (this.#selectedDate) {
      this.#input.value = this.#formatDisplay(this.#selectedDate);
      this.#input.classList.remove('ui-date--invalid');
      this.#fireOnDateChange(this.#selectedDate);
    }
  }

  #onInputKey(e) {
    if (e.key === 'Escape') {
      if (this.#isOpen) this.close();
      return;
    }

    if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (!this.#isOpen && !this.#input.readOnly && !this.#input.disabled) {
        e.preventDefault();
        this.open();
      }
      return;
    }

    if (!this.#config.allowManualInput) return;

    if (e.key === 'Enter') {
      const d = this.#parseDisplayDate(this.#input.value);
      if (d && !this.#isOutOfRange(d)) this.#selectDate(d);
    }
  }

  #bindDocEvents() {
		this.#onDocClickBound = (e) => {
			if (this.#justOpened) return;
			const path = e.composedPath();
			if (path.includes(this.#wrapper) || path.includes(this.#calendar)) return;
			this.close();
		};
    this.#onDocKeyBound = (e) => {
      if (e.key !== 'Escape') return;
      this.close();
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    this.#onRepositionBound = () => {
      if (!this.#isOpen || this.#justOpened) return;
      if (!this.#isInputInView()) { this.close(); return; }
      this.#positionCalendar();
    };

    document.addEventListener('click', this.#onDocClickBound);
    document.addEventListener('keydown', this.#onDocKeyBound, true);
    window.addEventListener('scroll', this.#onRepositionBound, true);
    window.addEventListener('resize', this.#onRepositionBound);
  }

  #unbindDocEvents() {
    if (this.#onDocClickBound) document.removeEventListener('click', this.#onDocClickBound);
    if (this.#onDocKeyBound) document.removeEventListener('keydown', this.#onDocKeyBound, true);
    if (this.#onRepositionBound) {
      window.removeEventListener('scroll', this.#onRepositionBound, true);
      window.removeEventListener('resize', this.#onRepositionBound);
    }
  }

  #cacheClippingAncestors() {
    this.#clippingAncestors = [];
    let el = this.#wrapper.parentElement;
    while (el && el !== document.documentElement) {
      const style = getComputedStyle(el);
      const clipsX = style.overflowX !== 'visible';
      const clipsY = style.overflowY !== 'visible';
      if (clipsX || clipsY) {
        this.#clippingAncestors.push({ el, clipsX, clipsY });
      }
      el = el.parentElement;
    }
  }

  #isInputInView() {
    if (!this.#wrapper?.isConnected) return false;
    const rect = this.#wrapper.getBoundingClientRect();

    if (rect.bottom <= 0 || rect.top >= window.innerHeight ||
        rect.right <= 0 || rect.left >= window.innerWidth) {
      return false;
    }

    for (const { el, clipsX, clipsY } of this.#clippingAncestors) {
      if (!el.isConnected) return false;
      const box = el.getBoundingClientRect();
      if (clipsY && (rect.bottom <= box.top || rect.top >= box.bottom)) return false;
      if (clipsX && (rect.right <= box.left || rect.left >= box.right)) return false;
    }

    return true;
  }

  #focusFirstDay() {
    const btn = this.#dayGrid?.querySelector('button:not([disabled])');
    if (btn) btn.focus();
  }

  #focusLastFocusable() {
    if (!this.#calendar) return;
    const buttons = this.#calendar.querySelectorAll('button:not([disabled]), select');
    const last = buttons[buttons.length - 1];
    if (last) last.focus();
  }

  #positionCalendar() {
    const rect = this.#wrapper.getBoundingClientRect();
    const calWidth = Math.max(this.#wrapper.offsetWidth, 280);
    const calHeight = this.#calendar.offsetHeight || 320;

    let left = rect.left;
    const maxLeft = window.innerWidth - calWidth - 8;
    if (left > maxLeft) left = Math.max(8, maxLeft);

    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    let top;
    if (spaceBelow < calHeight + 8 && spaceAbove > spaceBelow) {
      top = rect.top - calHeight - 4;
      if (top < 8) top = 8;
    } else {
      top = rect.bottom + 4;
    }

    this.#calendar.style.width = `${calWidth}px`;
    this.#calendar.style.left = `${left}px`;
    this.#calendar.style.top = `${top}px`;
    this.#calendar.style.bottom = 'auto';
    this.#calendar.style.marginTop = '0';
    this.#calendar.style.marginBottom = '0';
  }

  #genId(suffix) {
    return `ui-date-${Math.random().toString(36).slice(2, 8)}-${suffix}`;
  }

  static isAnyOpen() {
    for (const inst of DatePicker.#instances) {
      if (inst.#isOpen) return true;
    }
    return false;
  }

  static #ensureCleanupObserver() {
    if (DatePicker.#cleanupObserver) return;
    DatePicker.#cleanupObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.removedNodes.length > 0) {
          DatePicker.#scheduleCleanup();
          return;
        }
      }
    });
    DatePicker.#cleanupObserver.observe(document.body, { childList: true, subtree: true });
  }

  static #scheduleCleanup() {
    if (DatePicker.#cleanupScheduled) return;
    DatePicker.#cleanupScheduled = true;

    queueMicrotask(() => {
      DatePicker.#cleanupScheduled = false;

      for (const instance of Array.from(DatePicker.#instances)) {
        if (!instance.#input.isConnected) instance.destroy();
      }

      if (DatePicker.#instances.size === 0 && DatePicker.#cleanupObserver) {
        DatePicker.#cleanupObserver.disconnect();
        DatePicker.#cleanupObserver = null;
      }
    });
  }

  static initAll(userConfig = {}) {
    const inputs = document.querySelectorAll('input.ui-date:not(.ui-date--initialized)');
    inputs.forEach(input => {
      for (const inst of DatePicker.#instances) {
        if (inst.#input === input) return;
      }
      new DatePicker(input, userConfig);
    });
  }

  static destroyAll() {
    Array.from(DatePicker.#instances).forEach(i => i.destroy());
  }
}
