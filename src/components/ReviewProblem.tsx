import type { Ref } from "react";

/** 核实队列：这一条没办成的原因，写在按钮下面。要去那一单里改的（几个包裹在等单号，分不清是哪个），后面能直接打开。 */
export function ReviewProblem({ ref, text, open, onOpenOrder }: { ref?: Ref<HTMLParagraphElement>; text: string; open?: { orderId: string; packageId?: string }; onOpenOrder?: (info: { orderId: string; packageId?: string }) => void }) {
  return (
    <p ref={ref} className="form-msg form-msg-warn review-problem which-box" role="alert">
      {text}
      {open && onOpenOrder ? (
        <>
          {" "}
          <button type="button" className="od-link review-problem-open" onClick={() => onOpenOrder(open)}>
            打开这一单
          </button>
        </>
      ) : null}
    </p>
  );
}
