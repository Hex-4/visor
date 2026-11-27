// the club cheat sheet, shown in a side panel. plain html, bundled.

export const CHEATSHEET = `
<details open><summary>common tags</summary>
<table>
<tr><td><code>&lt;h1&gt;…&lt;/h1&gt;</code></td><td>big heading (h2–h6 get smaller)</td></tr>
<tr><td><code>&lt;p&gt;…&lt;/p&gt;</code></td><td>paragraph</td></tr>
<tr><td><code>&lt;a href="about.html"&gt;…&lt;/a&gt;</code></td><td>link</td></tr>
<tr><td><code>&lt;img src="https://…" alt="…"&gt;</code></td><td>image</td></tr>
<tr><td><code>&lt;ul&gt;&lt;li&gt;…&lt;/li&gt;&lt;/ul&gt;</code></td><td>bullet list (ol = numbered)</td></tr>
<tr><td><code>&lt;div&gt;…&lt;/div&gt;</code></td><td>a box to group stuff</td></tr>
<tr><td><code>&lt;strong&gt; &lt;em&gt;</code></td><td>bold, italics</td></tr>
<tr><td><code>&lt;button&gt;</code></td><td>a button</td></tr>
<tr><td><code>&lt;!-- note --&gt;</code></td><td>a comment (ctrl+/)</td></tr>
</table>
</details>

<details open><summary>common css</summary>
<pre>h1 {
  color: hotpink;
  background-color: black;
  font-size: 32px;
  font-family: monospace;
  text-align: center;
  padding: 16px;
  margin: 8px;
  border: 2px solid white;
  border-radius: 12px;
}</pre>
<p>pick things with: <code>h1</code> (a tag), <code>.cool</code> (class="cool"), <code>#top</code> (id="top")</p>
</details>

<details><summary>using images</summary>
<ol>
<li>find an image online</li>
<li>right-click it → <b>copy image address</b></li>
<li>paste it: <code>&lt;img src="paste here" alt="what it is"&gt;</code></li>
</ol>
<p>the link has to start with <code>https://</code>. if it shows a broken icon, the school filter might block that site, so try another image.</p>
</details>

<details><summary>design tips</summary>
<ul>
<li>keep text 16px or bigger, never under 12px</li>
<li>dark text on light, or light text on dark (contrast!)</li>
<li>pick 2–3 colours and stick to them</li>
<li>add padding so things can breathe</li>
<li>try <code>max-width: 700px; margin: auto;</code> on body</li>
</ul>
</details>

<details><summary>stuck?</summary>
<ol>
<li>read the squiggle. hover it for a hint</li>
<li>check for a missing <code>&gt;</code>, <code>;</code> or <code>}</code></li>
<li>hover a tag or property for docs</li>
<li>search it: "css how to center text mdn"</li>
<li>ask a friend, then ask a leader</li>
<li>time machine (⏲) can undo big mistakes</li>
</ol>
</details>

<details><summary>keys</summary>
<table>
<tr><td>ctrl+s</td><td>save (it already saves, lol)</td></tr>
<tr><td>ctrl+enter</td><td>refresh the preview</td></tr>
<tr><td>ctrl+p</td><td>present mode</td></tr>
<tr><td>ctrl+/</td><td>comment a line</td></tr>
<tr><td>tab</td><td>indent</td></tr>
<tr><td>esc</td><td>close panels</td></tr>
</table>
</details>
`;
