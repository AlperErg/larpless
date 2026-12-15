// LarpLess.cpp : Defines the entry point for the application.
//

#include "pch.h"
#include "LarpLess.h"

#include "AutolinkedNativeModules.g.h"

#include "NativeModules.h"

// LarpLess native modules (same names and JS contract as the Swift modules in macos/Focusline-macOS/Native).
// Including them here registers them with AddAttributedModules below.
#include "Native/FLAppShell.h"
#include "Native/FLFloatingPanel.h"
#include "Native/FLKeychain.h"
#include "Native/FLNowPlaying.h"
#include "Native/FLNotifications.h"
#include "Native/FLOllama.h"
#include "Native/FLPermissions.h"
#include "Native/FLPing.h"
#include "Native/FLScreenCapture.h"
#include "Native/FLScreenModel.h"
#include "Native/FLSound.h"
#include "Native/FLWebcam.h"
#include "Native/FLWindow.h"

#include <winrt/Windows.Graphics.h>
#include <winrt/Windows.UI.ViewManagement.h>

#include <algorithm>

namespace {

// Same canvases as src/ui/theme.ts and macos/Focusline-macOS/AppDelegate.mm (fl_syncWindowBackground).
void SyncMainWindowCanvas(HWND hwnd) {
  if (!hwnd) {
    return;
  }
  winrt::Windows::UI::ViewManagement::UISettings ui;
  const auto bg = ui.GetColorValue(winrt::Windows::UI::ViewManagement::UIColorType::Background);
  const bool dark = bg.R < 128;
  const COLORREF canvas = dark ? RGB(16, 17, 15) : RGB(243, 245, 248);
  const HBRUSH brush = CreateSolidBrush(canvas);
  if (brush) {
    SetClassLongPtrW(hwnd, GCLP_HBRBACKGROUND, reinterpret_cast<LONG_PTR>(brush));
    InvalidateRect(hwnd, nullptr, TRUE);
  }
  // Until JS applies the Appearance setting (FLFloatingPanel.setColorScheme), the title bar follows the system,
  // which is the setting's default.
  LarpLess::SetMainWindowDark(dark);
}

// The window's outer size and position for a client area of `client` px, kept inside the work area so the
// title bar is never above the top of the screen (#72). On a short screen (1366x768, or 1920x1080 at 150%)
// 720 dip of content plus the title bar is taller than the work area, and centring it put the bar off screen.
struct Placement {
  winrt::Windows::Graphics::RectInt32 rect;
  winrt::Windows::Graphics::SizeInt32 client;
};
Placement FitInWorkArea(winrt::Windows::Graphics::RectInt32 const &work, winrt::Windows::Graphics::SizeInt32 const &client,
                        winrt::Windows::Graphics::SizeInt32 const &outer) {
  const int32_t frameW{outer.Width - client.Width};
  const int32_t frameH{outer.Height - client.Height};
  const int32_t clientW{std::max<int32_t>(1, std::min(client.Width, work.Width - frameW))};
  const int32_t clientH{std::max<int32_t>(1, std::min(client.Height, work.Height - frameH))};
  const int32_t width{clientW + frameW};
  const int32_t height{clientH + frameH};
  const int32_t x{work.X + std::max<int32_t>(0, (work.Width - width) / 2)};
  const int32_t y{work.Y + std::max<int32_t>(0, (work.Height - height) / 2)};
  return {{x, y, width, height}, {clientW, clientH}};
}

} // namespace

// A PackageProvider containing any turbo modules you define within this app project
struct CompReactPackageProvider
    : winrt::implements<CompReactPackageProvider, winrt::Microsoft::ReactNative::IReactPackageProvider> {
 public: // IReactPackageProvider
  void CreatePackage(winrt::Microsoft::ReactNative::IReactPackageBuilder const &packageBuilder) noexcept {
    AddAttributedModules(packageBuilder, true);
  }
};

// The entry point of the Win32 application
_Use_decl_annotations_ int CALLBACK WinMain(HINSTANCE instance, HINSTANCE, PSTR /* commandLine */, int showCmd) {
  // PRIVACY: ONNX Runtime (webcam and screen model) has usage telemetry on by default. This switch has to be set
  // before the first Ort::Env exists; both Ort::Env sites also call DisableTelemetryEvents() in case a build
  // doesn't read it. __tests__/native/privacy.test.ts checks both.
  SetEnvironmentVariableW(L"ORT_DISABLE_TELEMETRY", L"1");

  // Initialize WinRT
  winrt::init_apartment(winrt::apartment_type::single_threaded);

  // Enable per monitor DPI scaling
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  // Find the path hosting the app exe file
  WCHAR appDirectory[MAX_PATH];
  GetModuleFileNameW(NULL, appDirectory, MAX_PATH);
  PathCchRemoveFileSpec(appDirectory, MAX_PATH);

  // Create a ReactNativeWin32App with the ReactNativeAppBuilder
  auto reactNativeWin32App{winrt::Microsoft::ReactNative::ReactNativeAppBuilder().Build()};

  // Configure the initial InstanceSettings for the app's ReactNativeHost
  auto settings{reactNativeWin32App.ReactNativeHost().InstanceSettings()};
  // Register any autolinked native modules
  RegisterAutolinkedNativeModulePackages(settings.PackageProviders());
  // Register any native modules defined within this app project
  settings.PackageProviders().Append(winrt::make<CompReactPackageProvider>());

    // When loading the JS bundle from a file (not Metro):
  // Set the path (on disk) where the .bundle file is located
  settings.BundleRootPath(std::wstring(L"file://").append(appDirectory).append(L"\\Bundle\\").c_str());

  // Set the name of the bundle file (without the .bundle extension)
  settings.JavaScriptBundleFile(L"index.windows");

  // JS Entry file to use when loading from Metro:
  settings.DebugBundlePath(L"index");

#if BUNDLE
  // Disable hot reload - bundle will be loaded from prebuilt bundle file.
  settings.UseFastRefresh(false);
#else
  // Enable hot reload - load the JS bundle from Metro
  settings.UseFastRefresh(true);
#endif
#if _DEBUG
  // For Debug builds. Offline bundles (BUNDLE) crash in Microsoft.ReactNative.dll if the direct
  // debugger is left on; Metro dev builds keep it for js-eval.
#if BUNDLE
  settings.UseDirectDebugger(false);
#else
  settings.UseDirectDebugger(true);
#endif
  // RNW draws a green "Loading" bar while the bundle loads when this is true (not our BootScreen).
  settings.UseDeveloperSupport(false);
#else
  // For Release builds:
  // Disable Direct Debugging of JS
  settings.UseDirectDebugger(false);
  // Disable the Developer Menu
  settings.UseDeveloperSupport(false);
#endif

  // Get the AppWindow so we can configure its initial title and size.
  // Mirrors macos/Focusline-macOS/AppDelegate.mm: 1100x720 content, centred, minimum 900x600.
  // AppWindow sizes are in physical pixels, so scale the macOS point sizes by the window's DPI.
  auto appWindow{reactNativeWin32App.AppWindow()};
  appWindow.Title(L"LarpLess");
  const HWND hwnd{winrt::Microsoft::UI::GetWindowFromWindowId(appWindow.Id())};
  LarpLess::MainWindow() = hwnd;
  SyncMainWindowCanvas(hwnd);
  const UINT dpi{GetDpiForWindow(hwnd)};
  // Title bar / Alt+Tab icon from the exe's icon resource (LarpLess.ico); AppWindow doesn't pick it up by itself.
  const int iconSize{GetSystemMetricsForDpi(SM_CXICON, dpi)};
  if (const auto icon{static_cast<HICON>(
          LoadImageW(instance, MAKEINTRESOURCEW(IDI_ICON1), IMAGE_ICON, iconSize, iconSize, LR_SHARED))}) {
    appWindow.SetIcon(winrt::Microsoft::UI::GetIconIdFromIcon(icon));
  }
  const double scale{dpi / 96.0};
  const auto px = [scale](int dip) { return static_cast<int32_t>(dip * scale); };
  const winrt::Windows::Graphics::SizeInt32 wanted{px(1100), px(720)};
  appWindow.ResizeClient(wanted);
  const auto workArea{winrt::Microsoft::UI::Windowing::DisplayArea::GetFromWindowId(
                          appWindow.Id(), winrt::Microsoft::UI::Windowing::DisplayAreaFallback::Primary)
                          .WorkArea()};
  // Shrink to the work area if the screen is too short or narrow, and never place the title bar above it.
  const auto placement{FitInWorkArea(workArea, wanted, appWindow.Size())};
  if (auto presenter{appWindow.Presenter().try_as<winrt::Microsoft::UI::Windowing::OverlappedPresenter>()}) {
    // The minimum can't be more than what fits, or Windows would grow the window back past the screen edge.
    presenter.PreferredMinimumWidth(std::min(px(900), placement.client.Width));
    presenter.PreferredMinimumHeight(std::min(px(600), placement.client.Height));
  }
  appWindow.MoveAndResize(placement.rect);
  // Closing the window quits the process. JS may already be gone, so quit Ollama here too, including the
  // llama-server runner that holds the model: Windows doesn't end child processes with their parent.
  // Skip the full quit if a launch/restart holds the lock rather than block the close on it.
  // During a session the close is held first (#74): JS ends and saves the session, then closes again with
  // FLAppShell.quit(). Logging off or shutting down doesn't come here.
  appWindow.Closing([](auto&&, winrt::Microsoft::UI::Windowing::AppWindowClosingEventArgs const &args) {
    if (LarpLess::FLAppShell::HoldClose()) {
      args.Cancel(true);
      return;
    }
    try {
      std::unique_lock lock{LarpLess::OllamaHost::g_busy, std::try_to_lock};
      if (lock.owns_lock()) LarpLess::OllamaHost::QuitApp();
    } catch (...) {
    }
    LarpLess::StopLocalOllama();
  });

  // Get the ReactViewOptions so we can set the initial RN component to load
  auto viewOptions{reactNativeWin32App.ReactViewOptions()};
  viewOptions.ComponentName(L"LarpLess");

  // Start the app
  reactNativeWin32App.Start();
}
