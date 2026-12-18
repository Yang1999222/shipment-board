function Mark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect
        x="1.25"
        y="1.25"
        width="29.5"
        height="29.5"
        rx="8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M8 22.2c3.8-.8 5.1-6.6 7.6-6.6 2.6 0 3.2 4.6 8.4 3.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="8" cy="22.2" r="1.6" fill="currentColor" />
      <circle cx="24" cy="19.3" r="1.6" fill="currentColor" />
    </svg>
  );
}

export function Header({
  asOf,
  sourceName,
}: {
  asOf: string;
  sourceName: string;
}) {
  return (
    <header className="mast">
      <div className="mast-title">
        <Mark />
        <div>
          <h1>物流进度</h1>
          <p className="lede">
            {sourceName} 快照，可本地录入单号。
          </p>
        </div>
      </div>
      <div className="mast-meta">
        <p className="asof">
          <span>快照</span>
          {asOf}
        </p>
        <p className="estimate">
          进度条按订单状态估算，不是承运商官方百分比。
        </p>
      </div>
    </header>
  );
}
