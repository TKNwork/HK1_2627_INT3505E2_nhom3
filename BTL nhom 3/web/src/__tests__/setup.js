import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom v26 chưa triển khai HTMLDialogElement.prototype.showModal / close;
// bổ sung shim chuẩn cho môi trường test để kiểm thử trọn vẹn vòng đời <dialog> và sự kiện close.
if (typeof HTMLDialogElement !== 'undefined') {
  if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '');
    };
  }
  if (typeof HTMLDialogElement.prototype.close !== 'function') {
    HTMLDialogElement.prototype.close = function close(returnValue) {
      if (returnValue !== undefined) {
        this.returnValue = String(returnValue);
      }
      const wasOpen = this.hasAttribute('open');
      this.removeAttribute('open');
      if (wasOpen) {
        this.dispatchEvent(new Event('close'));
      }
    };
  }
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.history.pushState({}, '', '/');
});
