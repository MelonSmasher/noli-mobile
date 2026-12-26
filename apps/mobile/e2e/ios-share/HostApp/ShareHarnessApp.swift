import SwiftUI
import UIKit

/// Scene-based, as iOS requires: one window holding the harness's controller.
@main
struct ShareHarnessApp: App {
  var body: some Scene {
    WindowGroup {
      HarnessView().ignoresSafeArea()
    }
  }
}

private struct HarnessView: UIViewControllerRepresentable {
  func makeUIViewController(context: Context) -> HarnessViewController { HarnessViewController() }
  func updateUIViewController(_ controller: HarnessViewController, context: Context) {}
}

/// A button per case, and a status line the UI tests read. Launched with `-shareCase`, it opens the
/// share sheet for that case as soon as it appears.
final class HarnessViewController: UIViewController {
  private let status = UILabel()
  private var sharedLaunchCase = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    status.text = "Ready"
    status.numberOfLines = 0
    status.accessibilityIdentifier = "harness.status"
    let stack = UIStackView(arrangedSubviews: [status])
    stack.axis = .vertical
    stack.spacing = 12
    for shareCase in ShareCase.allCases {
      let button = UIButton(type: .system)
      button.setTitle(shareCase.title, for: .normal)
      button.accessibilityIdentifier = "harness.share.\(shareCase.rawValue)"
      button.addAction(UIAction { [weak self, weak button] _ in self?.share(shareCase, from: button) }, for: .primaryActionTriggered)
      stack.addArrangedSubview(button)
    }
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 24),
    ])
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !sharedLaunchCase, let shareCase = ShareCase.launchCase else { return }
    sharedLaunchCase = true
    // Once the window has settled: a sheet presented before then never shows.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
      guard let self else { return }
      self.share(shareCase, from: self.status)
    }
  }

  /// The controller to present from: the window's topmost.
  private var presenter: UIViewController {
    var top = view.window?.rootViewController ?? self
    while let presented = top.presentedViewController { top = presented }
    return top
  }

  private func share(_ shareCase: ShareCase, from source: UIView?) {
    let sheet: UIActivityViewController
    do {
      switch try Fixtures(token: ShareCase.launchToken).items(for: shareCase) {
      case .activityItems(let items):
        sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
      case .itemProviders(let providers):
        sheet = UIActivityViewController(activityItemsConfiguration: UIActivityItemsConfiguration(itemProviders: providers))
      }
    } catch {
      status.text = "\(shareCase.rawValue): \(error.localizedDescription)"
      return
    }
    sheet.completionWithItemsHandler = { [weak self] activity, completed, _, error in
      let outcome = error.map { "failed: \($0.localizedDescription)" } ?? (completed ? "shared" : "cancelled")
      self?.status.text = "\(shareCase.rawValue): \(outcome) \(activity?.rawValue ?? "")"
    }
    if let popover = sheet.popoverPresentationController {
      let anchor = source ?? view!
      popover.sourceView = anchor
      popover.sourceRect = anchor.bounds
    }
    status.text = "\(shareCase.rawValue): sheet"
    presenter.present(sheet, animated: true)
  }
}
