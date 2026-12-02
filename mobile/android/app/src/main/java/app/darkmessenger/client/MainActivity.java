package app.darkmessenger.client;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SecureScreenPlugin.class);   // screenshot block for secret chats
        super.onCreate(savedInstanceState);
    }
}
