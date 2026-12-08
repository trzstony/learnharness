export async function stackRequest<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, init);
	if (response.status === 204) return undefined as T;
	const data = await response.json();
	if (!response.ok) throw new Error(data.error || "The stack request failed.");
	return data as T;
}
