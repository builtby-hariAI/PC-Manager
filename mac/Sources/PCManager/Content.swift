// Built by Hari - MIT License
// Built-in Markdown guides and the licence texts shown in About > Licenses.

import Foundation

struct Guide: Identifiable, Hashable {
    let id: String
    let title: String
    let markdown: String
}

enum Guides {
    static let all: [Guide] = [
        Guide(id: "first-open", title: "Opening the app the first time", markdown: """
        # Opening PC Manager the first time

        PC Manager is not signed with a paid Apple developer certificate, so macOS asks you to confirm it once.

        1. Open the app. macOS says it cannot verify the developer. Click **Done**.
        2. Open **System Settings > Privacy & Security** and scroll to the Security section.
        3. Click **Open Anyway** next to PC Manager and confirm with your password or Touch ID.

        After that it opens normally. After an update macOS may ask again, and some permissions may need to be allowed again.
        """),
        Guide(id: "menu-bar", title: "Reading the menu bar numbers", markdown: """
        # Reading the menu bar numbers

        The text next to the icon shows CPU load, memory in use and the CPU temperature.

        - **CPU** is the share of all cores that is busy right now.
        - **RAM** is memory in use, including compressed memory. High is normal on a Mac; look at memory pressure instead.
        - **Temperature** is the hottest CPU sensor we can read. Fanless MacBook Air models run warm and slow down instead of spinning a fan.

        The menu bar text updates every 5 seconds. Open the popover or the window for the 2 second live view.
        """),
        Guide(id: "free-space", title: "Free up disk space safely", markdown: """
        # Free up disk space safely

        1. Open **Storage** and press **Scan folders** to see which folders are biggest.
        2. Open **Cleanup** and press **Scan**. You get a list first; nothing happens until you tick items and confirm.
        3. Items go to the **Trash**, never straight to deletion. You can put them back from the Trash.
        4. Empty the Trash yourself when you are happy.

        Caches are rebuilt by the apps that own them, so the next launch of those apps can be a little slower.
        """),
        Guide(id: "login-items", title: "Apps that open at login", markdown: """
        # Apps that open at login

        macOS keeps login items in **System Settings > General > Login Items**. PC Manager can show its own status and list the
        background helper files (launch agents) found on this Mac, but changes to other apps are made in System Settings.

        - Turn off things you do not use; each one costs memory and battery.
        - Helpers under **System (daemon)** belong to installed software. Leave them unless you removed that software.
        """),
        Guide(id: "temps", title: "Temperatures, fans and power", markdown: """
        # Temperatures, fans and power

        Sensors are read without administrator rights, so PC Manager shows values but never controls fans.

        - Apple Silicon Macs have no single "CPU temperature"; we show the hottest core-cluster sensor.
        - A value of **-** means this Mac does not expose that sensor. That is normal, not an error.
        - Sustained load above about 90 C is worth a look: check for a runaway app in Activity Monitor and make sure vents are clear.
        """)
    ]
}

enum Licenses {
    static let statsMIT = """
    Stats (exelban/stats)
    https://github.com/exelban/stats

    The sensor readers in PC Manager (SMC, sensor key table, IOReport power and frequency, RAM, battery and disk logic) are adapted
    from Stats. The "Stats" name and icon are not used.

    MIT License

    Copyright (c) 2019 Serhiy Mytrovtsiy

    Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation
    files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy,
    modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
    Software is furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
    WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
    COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
    OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
    """

    static let sparkle = """
    Sparkle
    https://github.com/sparkle-project/Sparkle

    Software updates use the Sparkle framework (Copyright (c) Andy Matuschak, Sparkle Project contributors), distributed under
    its own permissive licence. The full text is in Sparkle.framework and at the address above.
    """

    static let app = """
    PC Manager - Built by Hari. MIT License.
    """
}
