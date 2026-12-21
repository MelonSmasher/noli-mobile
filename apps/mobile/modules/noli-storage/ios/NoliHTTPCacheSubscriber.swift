import ExpoModulesCore
import Foundation
import WebKit

/// At launch, before any request: the shared URL cache, which every default or shared
/// URLSession uses (React Native's networking, expo's fetch and file downloads, URLSession.shared),
/// keeps responses in memory only. On disk, cacheable responses, private ones included, would stay
/// in Library/Caches/<bundle id>/Cache.db (section 9.3 of .noli-port/PORT-PLAN.md). What earlier
/// builds left there is removed off the main thread, through the cache that owns the database.
///
/// WebViews use non-persistent stores (react-native-webview's, the preview tunnel), so WebKit's
/// default store only holds what earlier builds left: its caches, cookies and web storage go at
/// launch too.
public final class NoliHTTPCacheSubscriber: ExpoAppDelegateSubscriber {
  static let memoryCapacity = 20 * 1024 * 1024

  public func application(
    _ application: UIApplication,
    willFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let onDisk = URLCache.shared
    URLCache.shared = URLCache(memoryCapacity: Self.memoryCapacity, diskCapacity: 0, directory: nil)
    DispatchQueue.global(qos: .utility).async { onDisk.removeAllCachedResponses() }
    WKWebsiteDataStore.default().removeData(
      ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
      modifiedSince: .distantPast
    ) {}
    return true
  }
}
