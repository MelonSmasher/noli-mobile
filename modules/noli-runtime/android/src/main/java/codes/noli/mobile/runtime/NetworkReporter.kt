package codes.noli.mobile.runtime

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.os.Handler
import android.os.HandlerThread
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.SocketException

/**
 * Describes the device network for `noli_mesh_set_network`: every interface
 * from [NetworkInterface] (addresses with prefix length, no zone) plus the
 * default network's interface and IPv4 gateway from its [LinkProperties].
 * Never invents an interface: a default interface that is not in the list is
 * sent as "". No VPN service is involved.
 */
internal class NetworkReporter(
    context: Context,
    private val report: (String) -> Unit,
) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val lock = Any()
    private var callbackThread: HandlerThread? = null
    private var defaultLink: LinkProperties? = null

    private val callback =
        object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                changed(connectivity.getLinkProperties(network))
            }

            override fun onLinkPropertiesChanged(
                network: Network,
                linkProperties: LinkProperties,
            ) {
                changed(linkProperties)
            }

            override fun onLost(network: Network) {
                changed(null)
            }
        }

    /** The current network as Mesh Core JSON, read synchronously. */
    fun currentReport(): String {
        val link =
            synchronized(lock) {
                defaultLink ?: connectivity.activeNetwork?.let { connectivity.getLinkProperties(it) }
            }
        return describe(link)
    }

    /** "available" while the device has a default network, otherwise "unavailable". */
    fun availability(): String {
        val link =
            synchronized(lock) {
                defaultLink ?: connectivity.activeNetwork?.let { connectivity.getLinkProperties(it) }
            }
        return if (link != null) "available" else "unavailable"
    }

    /** Reports on every default-network change until [stop]. */
    fun start() {
        val thread = HandlerThread("noli-mesh-network").apply { start() }
        synchronized(lock) { callbackThread = thread }
        connectivity.registerDefaultNetworkCallback(callback, Handler(thread.looper))
    }

    fun stop() {
        val thread = synchronized(lock) { callbackThread.also { callbackThread = null } } ?: return
        connectivity.unregisterNetworkCallback(callback)
        thread.quitSafely()
    }

    private fun changed(link: LinkProperties?) {
        synchronized(lock) { defaultLink = link }
        report(describe(link))
    }

    companion object {
        fun describe(link: LinkProperties?): String {
            val interfaces = JSONArray()
            val names = HashSet<String>()
            for (iface in enumerate()) {
                names += iface.name
                interfaces.put(describe(iface))
            }
            val defaultName = link?.interfaceName?.takeIf { it in names } ?: ""
            return JSONObject()
                .put("interfaces", interfaces)
                .put("default_interface", defaultName)
                .put("gateway", if (defaultName.isEmpty()) "" else gateway(link))
                .toString()
        }

        private fun enumerate(): List<NetworkInterface> =
            try {
                NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
            } catch (ignored: SocketException) {
                emptyList()
            }

        private fun describe(iface: NetworkInterface): JSONObject {
            val addresses = iface.interfaceAddresses.filter { it.address != null }
            // Only IPv4 addresses of broadcast-capable interfaces carry a broadcast address.
            val broadcast = addresses.any { it.broadcast != null }
            val addrs = JSONArray()
            for (address in addresses) {
                // hostAddress of an IPv6 address may end in a %zone, which the report must not carry.
                address.address.hostAddress?.let { host ->
                    addrs.put("${host.substringBefore('%')}/${address.networkPrefixLength}")
                }
            }
            return JSONObject()
                .put("name", iface.name)
                .put("index", iface.index)
                .put("mtu", flag { iface.mtu } ?: 0)
                .put("up", flag { iface.isUp } ?: false)
                .put("broadcast", broadcast)
                .put("loopback", flag { iface.isLoopback } ?: false)
                .put("point_to_point", flag { iface.isPointToPoint } ?: false)
                .put("multicast", flag { iface.supportsMulticast() } ?: false)
                .put("addrs", addrs)
        }

        /** An interface that vanished mid-enumeration answers with SocketException. */
        private inline fun <T> flag(read: () -> T): T? =
            try {
                read()
            } catch (ignored: SocketException) {
                null
            }

        /** The IPv4 default route's gateway, or "" (for example on cellular). */
        private fun gateway(link: LinkProperties?): String =
            link
                ?.routes
                ?.firstOrNull { route ->
                    val gw = route.gateway
                    route.isDefaultRoute && gw is Inet4Address && !gw.isAnyLocalAddress
                }?.gateway
                ?.hostAddress ?: ""
    }
}
