import Capacitor
import ObjectiveC
import StoreKit
import UIKit
import os

/// The app's shell: Capacitor's bridge controller plus what the page cannot see
/// for itself. iPhone Duo keeps the camera island and the status cluster in a
/// column down one side of the screen; iOS reports them to a view as occlusion
/// regions, and the page keeps its rail clear of them.
final class ScrapsBridgeViewController: CAPBridgeViewController {
    private let reservedRegions = ReservedRegionsPlugin()

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(reservedRegions)
        bridge?.registerPluginInstance(AppIconPlugin())
        bridge?.registerPluginInstance(PurchasesPlugin())
        Self.removeFormBar()
        // Until the page paints, the web view shows through; it keeps the launch
        // screen's colour, which is the page's own in light and in dark.
        if let launch = UIColor(named: "LaunchBackground") {
            webView?.backgroundColor = launch
            webView?.scrollView.backgroundColor = launch
        }
    }

    /// Takes away the previous, next and done bar iOS floats above the keys of a web
    /// form, which covers a dialog's buttons; this is a note app, not a form. WebKit
    /// offers no setting for it. Capacitor's Keyboard plugin does this too, but it also
    /// stops the web view observing the keyboard, which the page lays itself out by.
    private static func removeFormBar() {
        let name = ["WK", "Content", "View"].joined()
        let selector = #selector(getter: UIResponder.inputAccessoryView)
        guard let view = NSClassFromString(name),
              let method = class_getInstanceMethod(view, selector) else { return }
        let none: @convention(block) (AnyObject) -> UIView? = { _ in nil }
        method_setImplementation(method, imp_implementationWithBlock(none))
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        fillWindow()
        clearWindowControls()
        reservedRegions.publish()
    }

    /// Keeps the web view the size of its window. The status bar plugin moves it
    /// down by how much taller the status bar is than the view's top inset: meant
    /// for a doubled bar on an old iPhone, and wrong in an iPad window, where the
    /// bar is the screen's and the inset the window's, so the window's black showed
    /// in a strip above the page. The page keeps clear of the safe area itself.
    private func fillWindow() {
        guard let window = view.window, view.frame != window.bounds else { return }
        view.frame = window.bounds
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        clearWindowControls()
        reservedRegions.publish()
    }

    /// In an iPad window iOS draws the window's controls over its top leading
    /// corner and leaves them out of the safe area, which is all the page lays
    /// itself out by. The height they take is added to the safe area here, so the
    /// page starts below them. It is measured on the window, which this addition
    /// does not reach, so it goes again when the window fills the screen and its
    /// controls hide. An iPhone has no such controls; there the same measure is
    /// the screen's rounded corners, which the page already allows for.
    private func clearWindowControls() {
        guard #available(iOS 26.0, *), traitCollection.userInterfaceIdiom == .pad,
              let window = view.window else { return }
        let clear = window.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top
        let extra = max(0, clear - window.safeAreaInsets.top)
        guard abs(additionalSafeAreaInsets.top - extra) > 0.5 else { return }
        additionalSafeAreaInsets.top = extra
    }
}

/// `ReservedRegions.get()` answers with the occlusion regions of the web view, in
/// its own coordinate space (CSS pixels on the page), and a `reservedRegions`
/// event follows every change: a fold, a turn, or the island growing.
final class ReservedRegionsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ReservedRegionsPlugin"
    let jsName = "ReservedRegions"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise)
    ]
    private let log = Logger(subsystem: "com.scrapscache.app", category: "reserved-regions")
    private var lastPublished: String?

    @objc func get(_ call: CAPPluginCall) {
        // An iOS before 27.1 cannot read the regions; it says so, and the page
        // keeps its stylesheet's values rather than taking an empty report.
        DispatchQueue.main.async {
            guard let regions = self.current() else { return call.resolve(["supported": false]) }
            call.resolve(["supported": true, "regions": regions])
        }
    }

    func publish() {
        guard let regions = current() else { return }
        let encoded = (try? JSONSerialization.data(withJSONObject: regions))
            .map { String(decoding: $0, as: UTF8.self) } ?? "[]"
        guard encoded != lastPublished else { return }
        lastPublished = encoded
        log.debug("occlusion regions \(encoded, privacy: .public)")
        notifyListeners("reservedRegions", data: ["regions": regions])
    }

    private func current() -> [[String: Any]]? {
        guard #available(iOS 27.1, *), let view = bridge?.webView else { return nil }
        return view.reservedRegions(kind: .occlusion).map { region in
            [
                "x": region.frame.minX,
                "y": region.frame.minY,
                "width": region.frame.width,
                "height": region.frame.height,
                "active": region.isActive
            ]
        }
    }
}

/// Settings > App icon. `AppIcon.get()` answers whether iOS offers alternate
/// icons and which one shows (no `alternate` for the app's own icon);
/// `AppIcon.set({ alternate })` changes it, and a null alternate puts the app's
/// own back. Each alternate is named after the app's own icon set,
/// `AppIcon-<alternate>`, or `AppIcon-Dev-<alternate>` under the DEV band in the
/// dev app: the sets the App target lists in ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES.
/// iOS confirms a change with an alert of its own.
final class AppIconPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AppIconPlugin"
    let jsName = "AppIcon"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise)
    ]

    /// "AppIcon-" or "AppIcon-Dev-": the app's own icon set, from the Info.plist
    /// the asset catalog compiler writes it into.
    private static let prefix: String = {
        let icons = Bundle.main.object(forInfoDictionaryKey: "CFBundleIcons") as? [String: Any]
        let primary = icons?["CFBundlePrimaryIcon"] as? [String: Any]
        return "\(primary?["CFBundleIconName"] as? String ?? "AppIcon")-"
    }()

    @objc func get(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let app = UIApplication.shared
            var result: [String: Any] = ["supported": app.supportsAlternateIcons]
            if let name = app.alternateIconName, name.hasPrefix(Self.prefix) {
                result["alternate"] = String(name.dropFirst(Self.prefix.count))
            }
            call.resolve(result)
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        let name = call.getString("alternate").map { Self.prefix + $0 }
        DispatchQueue.main.async {
            let app = UIApplication.shared
            guard app.supportsAlternateIcons else {
                return call.reject("This device keeps the app's own icon")
            }
            app.setAlternateIconName(name) { error in
                if let error { call.reject(error.localizedDescription) } else { call.resolve() }
            }
        }
    }
}

/// Storage plans bought through the App Store. The page asks for products by id,
/// starts a purchase, and gets back what the App Store signed; the sync server
/// verifies that signature itself, so nothing here decides who has paid. A
/// purchase stays unfinished until the page says the server has it.
/// `Purchases.info()` names the app, whose bundle id prefixes its product ids.
final class PurchasesPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PurchasesPlugin"
    let jsName = "Purchases"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "products", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "current", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manage", returnType: CAPPluginReturnPromise)
    ]

    @objc func info(_ call: CAPPluginCall) {
        call.resolve([
            "bundleId": Bundle.main.bundleIdentifier ?? "",
            "canPay": AppStore.canMakePayments
        ])
    }

    @objc func products(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        Task {
            do {
                let products = try await Product.products(for: ids)
                call.resolve([
                    "products": products.map { ["id": $0.id, "price": $0.displayPrice] }
                ])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func purchase(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("No product was named") }
        Task {
            do {
                guard let product = try await Product.products(for: [id]).first else {
                    return call.reject("The App Store does not offer this plan")
                }
                switch try await product.purchase() {
                case .success(let result):
                    guard case .verified(let transaction) = result else {
                        return call.reject("The App Store could not confirm this purchase")
                    }
                    // Left unfinished: the page finishes it once the server has taken it.
                    var answer = await Self.signed(result, transaction)
                    answer["outcome"] = "purchased"
                    call.resolve(answer)
                case .pending:
                    call.resolve(["outcome": "pending"])
                case .userCancelled:
                    call.resolve(["outcome": "cancelled"])
                @unknown default:
                    call.reject("The App Store answered in a way this version does not know")
                }
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func current(_ call: CAPPluginCall) {
        Task {
            var purchases: [[String: Any]] = []
            for await result in Transaction.currentEntitlements {
                guard case .verified(let transaction) = result,
                    transaction.productType == .autoRenewable
                else { continue }
                purchases.append(await Self.signed(result, transaction))
            }
            call.resolve(["purchases": purchases])
        }
    }

    /// Marks a subscription's transactions delivered, once the server has
    /// accepted it. Until then the App Store keeps them, so a purchase the server
    /// never heard of is not lost with a closed app or a dropped connection.
    @objc func finish(_ call: CAPPluginCall) {
        guard let id = call.getString("originalId") else { return call.reject("No purchase was named") }
        Task {
            for await result in Transaction.unfinished {
                if case .verified(let transaction) = result, String(transaction.originalID) == id {
                    await transaction.finish()
                }
            }
            call.resolve()
        }
    }

    @objc func restore(_ call: CAPPluginCall) {
        Task {
            do {
                try await AppStore.sync()
                call.resolve()
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func manage(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let scene = self.bridge?.viewController?.view.window?.windowScene else {
                return call.reject("The subscription settings could not be opened")
            }
            do {
                try await AppStore.showManageSubscriptions(in: scene)
                call.resolve()
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    /// A purchase as the App Store signed it, with the renewal state of its
    /// subscription when the App Store has one to give.
    private static func signed(
        _ result: VerificationResult<Transaction>, _ transaction: Transaction
    ) async -> [String: Any] {
        var answer: [String: Any] = [
            "signedTransaction": result.jwsRepresentation,
            "originalId": String(transaction.originalID)
        ]
        guard let group = transaction.subscriptionGroupID,
            let statuses = try? await Product.SubscriptionInfo.status(for: group)
        else { return answer }
        for status in statuses {
            guard case .verified(let held) = status.transaction,
                held.originalID == transaction.originalID
            else { continue }
            answer["signedRenewal"] = status.renewalInfo.jwsRepresentation
        }
        return answer
    }
}
