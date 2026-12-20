export function manageModalFocus(dialog, onClose, doc = dialog.ownerDocument) {
  const previous = doc.activeElement;
  const overflow = doc.body.style.overflow;
  doc.body.style.overflow = "hidden";
  const controls = () => [...dialog.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, [tabindex]')]
    .filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length && doc.defaultView.getComputedStyle(el).visibility === "visible");
  (controls()[0] || dialog).focus();
  const keydown = event => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Tab") {
      const items = controls();
      const index = items.indexOf(doc.activeElement);
      if (!items.length || index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
        event.preventDefault();
        (items[event.shiftKey ? items.length - 1 : 0] || dialog).focus();
      }
    }
  };
  doc.addEventListener("keydown", keydown);
  return () => {
    doc.removeEventListener("keydown", keydown);
    doc.body.style.overflow = overflow;
    if (previous?.isConnected) previous.focus();
  };
}
