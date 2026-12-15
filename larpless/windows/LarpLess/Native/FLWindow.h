// Shared helpers for the LarpLess Windows modules: the main window handle and bringing it to the front
// (the Windows equivalent of the macOS "activate app + show main window").
#pragma once

#include <NativeModules.h>
#include <dwmapi.h>

#pragma comment(lib, "dwmapi.lib")

namespace LarpLess {

// Set once in WinMain (LarpLess.cpp) from the ReactNativeWin32App's AppWindow.
inline HWND &MainWindow() noexcept {
  static HWND hwnd{nullptr};
  return hwnd;
}

// Light or dark title bar on the main window, to match the app's theme (#72). Windows draws a light bar
// unless asked. DWMWA_USE_IMMERSIVE_DARK_MODE is 20 from Windows 10 2004 (the package's MinVersion);
// it's written as a number because older SDK headers don't name it. Call on the UI thread.
inline void SetMainWindowDark(bool dark) noexcept {
  const HWND hwnd{MainWindow()};
  if (!hwnd) {
    return;
  }
  constexpr DWORD kUseImmersiveDarkMode{20};
  const BOOL value{dark ? TRUE : FALSE};
  if (FAILED(DwmSetWindowAttribute(hwnd, kUseImmersiveDarkMode, &value, sizeof(value)))) {
    return;
  }
  // Windows 10 only repaints the frame in the new colours when it's told the frame changed.
  SetWindowPos(hwnd, nullptr, 0, 0, 0, 0,
               SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
}

// Restores and focuses the main window. Call on the UI thread.
inline void BringMainWindowToFront() noexcept {
  const HWND hwnd{MainWindow()};
  if (!hwnd) {
    return;
  }
  ShowWindow(hwnd, IsIconic(hwnd) ? SW_RESTORE : SW_SHOW);
  // Windows only lets the foreground process change focus; briefly sharing input with it lifts that lock.
  const HWND foreground{GetForegroundWindow()};
  const DWORD foregroundThread{foreground ? GetWindowThreadProcessId(foreground, nullptr) : 0};
  const DWORD thisThread{GetCurrentThreadId()};
  const bool attached{foregroundThread != 0 && foregroundThread != thisThread &&
                      AttachThreadInput(thisThread, foregroundThread, TRUE) != FALSE};
  SetForegroundWindow(hwnd);
  BringWindowToTop(hwnd);
  if (attached) {
    AttachThreadInput(thisThread, foregroundThread, FALSE);
  }
}

// Runs BringMainWindowToFront on the UI thread.
inline void BringMainWindowToFront(winrt::Microsoft::ReactNative::ReactContext const &context) noexcept {
  context.UIDispatcher().Post([] { BringMainWindowToFront(); });
}

} // namespace LarpLess
