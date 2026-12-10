# Hosting and VPN network data

The traffic gate matches incoming addresses against a local CIDR file. The updater downloads the same public feeds for every installation and sends no visit records or client addresses to the feed publishers.

| Publisher | Data used |
| --- | --- |
| [X4BNet](https://github.com/X4BNet/lists_vpn) | The `output/datacenter/ipv4.txt` and `output/datacenter/ipv6.txt` lists include known hosting providers and VPNs. Both files come from the same Git commit. |
| [Amazon Web Services](https://docs.aws.amazon.com/vpc/latest/userguide/aws-ip-ranges.html) | The `AMAZON` ranges in both families of the [official feed](https://ip-ranges.amazonaws.com/ip-ranges.json). AWS excludes customer-owned BYOIP and some services. |
| [Google Cloud](https://docs.cloud.google.com/compute/docs/faq#find_ip_range) | Global and regional customer-usable IPv4 and IPv6 ranges in the [official cloud feed](https://www.gstatic.com/ipranges/cloud.json). |

IP address data powered by [IPLocate.io](https://www.iplocate.io). X4BNet builds its lists using the [IPLocate IP-to-ASN database](https://github.com/iplocate/ip-address-databases/tree/main/ip-to-asn), licensed under [Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/). This installation validates, combines and collapses the ranges. The X4BNet-derived data retains its upstream notices and the adapted IPLocate material is available under the same CC BY-SA license. AWS and Google retain their respective rights to their published data.

### Update behavior

Run `python3 update_networks.py` to replace `/var/lib/asmblog-trafficgate/networks.txt`. Use `--output PATH` for another destination. The destination directory must allow writes only by the updater or an administrator. The gate needs read access.

Each refresh checks that all three sources include enough valid public addresses in both families and that combined coverage stays within the configured bounds. It publishes the complete file with an atomic rename. An incomplete download or invalid feed leaves the previous version available and reports an error. Initialize the file successfully before exposing the gate to visitors.

Network ownership changes and some providers announce customer-owned addresses. Shared VPN and enterprise exits can be used by real people. The list is one signal for presenting a challenge, and it cannot identify every hosting address.

### X4BNet MIT notice

Copyright (c) 2026 X4B (Mathew Heard)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
