import { createElement } from "react";
import "@material/web/icon/icon.js";
import KeyRoundSvg from "@material-symbols/svg-400/rounded/key.svg?raw";
import PlusSvg from "@material-symbols/svg-400/rounded/add.svg?raw";
import LayersSvg from "@material-symbols/svg-400/rounded/layers.svg?raw";
import LaptopSvg from "@material-symbols/svg-400/rounded/laptop_mac.svg?raw";
import MonitorSvg from "@material-symbols/svg-400/rounded/desktop_windows.svg?raw";
import Clock3Svg from "@material-symbols/svg-400/rounded/schedule.svg?raw";
import ShieldCheckSvg from "@material-symbols/svg-400/rounded/verified_user.svg?raw";
import ArrowRightSvg from "@material-symbols/svg-400/rounded/arrow_forward.svg?raw";
import ChevronLeftSvg from "@material-symbols/svg-400/rounded/chevron_left.svg?raw";
import ChevronRightSvg from "@material-symbols/svg-400/rounded/chevron_right.svg?raw";
import XSvg from "@material-symbols/svg-400/rounded/close.svg?raw";
import CopySvg from "@material-symbols/svg-400/rounded/content_copy.svg?raw";
import RefreshCwSvg from "@material-symbols/svg-400/rounded/refresh.svg?raw";
import LogOutSvg from "@material-symbols/svg-400/rounded/logout.svg?raw";
import MoonSvg from "@material-symbols/svg-400/rounded/dark_mode.svg?raw";
import SunSvg from "@material-symbols/svg-400/rounded/light_mode.svg?raw";
import HistorySvg from "@material-symbols/svg-400/rounded/history.svg?raw";
import UsersSvg from "@material-symbols/svg-400/rounded/group.svg?raw";
import ActivitySvg from "@material-symbols/svg-400/rounded/monitor_heart.svg?raw";
import ReceiptTextSvg from "@material-symbols/svg-400/rounded/receipt_long.svg?raw";

// Material Symbols Rounded. Only the local vector paths enter the DOM.
function symbol(source: string) {
  const d = source.match(/<path d="([^"]+)"/)?.[1];
  return function SymbolIcon({ size = 24 }: { size?: number }) {
    return createElement(
      "md-icon",
      {
        "aria-hidden": true,
        style: { width: size, height: size, fontSize: size },
      },
      <svg viewBox="0 -960 960 960" fill="currentColor">
        <path d={d} />
      </svg>,
    );
  };
}
export const KeyRound = symbol(KeyRoundSvg);
export const Plus = symbol(PlusSvg);
export const Layers = symbol(LayersSvg);
export const Laptop = symbol(LaptopSvg);
export const Monitor = symbol(MonitorSvg);
export const Clock3 = symbol(Clock3Svg);
export const ShieldCheck = symbol(ShieldCheckSvg);
export const ArrowRight = symbol(ArrowRightSvg);
export const ChevronLeft = symbol(ChevronLeftSvg);
export const ChevronRight = symbol(ChevronRightSvg);
export const X = symbol(XSvg);
export const Copy = symbol(CopySvg);
export const RefreshCw = symbol(RefreshCwSvg);
export const LogOut = symbol(LogOutSvg);
export const Moon = symbol(MoonSvg);
export const Sun = symbol(SunSvg);
export const History = symbol(HistorySvg);
export const Users = symbol(UsersSvg);
export const Activity = symbol(ActivitySvg);
export const ReceiptText = symbol(ReceiptTextSvg);
